/**
 * Runs: the only way anything happens in an application. Asked for here, approved here when it changes something, carried
 * out in one person's browser, and settled here once. The browser is told what to do, never decides what is allowed:
 *
 *   - a read of an AVAILABLE operation runs when asked; a CANDIDATE runs only as a check a person starts themselves;
 *   - every write waits for the person whose session it will use to approve that exact input;
 *   - a run that may have happened is `unknown`: it is never repeated, by anyone.
 */
import { fail, s } from "@feltdb/feltkit";
import { redact } from "../shared/discovery/redact.js";
import { mergeShape, mismatches, shapeOf } from "../shared/discovery/shape.js";
import type { Mechanism, Shape } from "../shared/discovery/types.js";
import { app, applications, asks, operations, runs, workflowRuns } from "./app.js";
import { checkInput, demote, record, who } from "./_lib.js";
import { advance } from "./_workflows.js";

const LEASE = 3 * 60_000, WAIT = 30 * 60_000, KEEP = 24 * 3_600_000;
const OPEN = ["awaiting_approval", "ready", "running"] as const;

export interface NewRun { operation: any; input: Record<string, unknown>; purpose: "validate" | "use"; person: { id: string; name: string }; requestedBy: "person" | "eve" | "workflow"; reason?: string; askId?: string; requestKey?: string; workflowRunId?: string; stepId?: string }

/** Records a run in the state its effect calls for. Every caller has checked who may ask. */
export async function createRun(ctx: any, r: NewRun): Promise<string> {
  const { operation: o, purpose } = r;
  if (purpose === "use" && o.stage !== "AVAILABLE") fail("FAILED_PRECONDITION", `“${o.title}” is not available to the workspace.`);
  if (o.stage === "DEPRECATED") fail("FAILED_PRECONDITION", `“${o.title}” was withdrawn.`);
  if (o.mechanism.kind === "http" && o.limitations.some((l: string) => l.startsWith("The application signs this request"))) fail("FAILED_PRECONDITION", `“${o.title}” cannot run from a browser session: the application signs it with a credential of its own.`);
  checkInput(o, r.input);
  return ctx.db.insert(runs, {
    applicationId: o.applicationId, operationId: o.id, operationVersion: o.version, purpose, input: r.input, effect: o.effect, status: o.effect === "write" ? "awaiting_approval" : "ready",
    person: r.person, personId: r.person.id, requestedBy: r.requestedBy, ...(r.reason ? { reason: r.reason.slice(0, 500) } : {}), ...(r.askId ? { askId: r.askId } : {}), ...(r.requestKey ? { requestKey: r.requestKey } : {}), ...(r.workflowRunId ? { workflowRunId: r.workflowRunId, stepId: r.stepId } : {}), createdAt: Date.now(),
  });
}

const start = (purpose: "validate" | "use") => app.mutation({
  access: "everywhere.operate",
  args: { operationId: s.string(), input: s.record(s.unknown()) },
  returns: s.string(),
  handler: async (ctx, a) => {
    const operation = await ctx.db.get(operations, a.operationId);
    if (!operation) fail("NOT_FOUND", "No such operation.");
    await tidy(ctx);
    return createRun(ctx, { operation, input: a.input as Record<string, unknown>, purpose, person: who(ctx), requestedBy: "person" });
  },
});
/** Uses an available operation. */
export const use = start("use");
/** Checks an operation by running it once, as the person asking, and comparing what comes back with what was seen. */
export const check = start("validate");

async function mine(ctx: any, id: string) {
  const r = await ctx.db.get(runs, id);
  // Another person's run is acted on by that person only: it uses their session.
  if (!r || r.person.id !== who(ctx).id) fail("NOT_FOUND", "No such run of yours.");
  return r;
}

export const approve = app.mutation({
  access: "everywhere.operate",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const r = await mine(ctx, id), o = await ctx.db.get(operations, r.operationId);
    if (r.status !== "awaiting_approval") fail("FAILED_PRECONDITION", "It is no longer waiting for approval.");
    if (Date.now() - r.createdAt > WAIT) { await ctx.db.patch(runs, id, { status: "expired", finishedAt: Date.now() }); return "expired"; }
    // What is approved is what was shown: the operation must be the one the run was made for.
    if (!o || o.version !== r.operationVersion || o.stage === "DEPRECATED" || (r.purpose === "use" && o.stage !== "AVAILABLE")) fail("FAILED_PRECONDITION", "The operation changed since this was asked for. Ask again.");
    await ctx.db.patch(runs, id, { status: "ready", approvedAt: Date.now() });
    return "ready";
  },
});

export const deny = app.mutation({
  access: "everywhere.operate",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const r = await mine(ctx, id);
    if (r.status !== "awaiting_approval" && r.status !== "ready") fail("FAILED_PRECONDITION", "It already started.");
    await ctx.db.patch(runs, id, { status: "denied", finishedAt: Date.now() });
    await record(ctx, who(ctx), { applicationId: r.applicationId, operationId: r.operationId, runId: id, kind: "denied", summary: "The person said no. Nothing was sent to the application." });
    await advance(ctx, r.workflowRunId);
    return null;
  },
});

/** How a write is confirmed: by reading the record back through another operation we know, never by trusting its answer. */
async function readBack(ctx: any, o: any): Promise<{ how: "record" | "gone" | "listed"; mechanism: Mechanism; fields: string[] } | null> {
  const m = o.mechanism as Mechanism;
  if (m.kind !== "http") return null;
  const others = (await ctx.db.find(operations, { applicationId: o.applicationId })).filter((x: any) => x.effect === "read" && x.stage !== "DEPRECATED" && x.mechanism.kind === "http" && x.mechanism.origin === m.origin);
  const onRecord = m.path.endsWith("}"), record = others.find((x: any) => (onRecord ? x.mechanism.path === m.path : x.mechanism.path === `${m.path}/{id}`));
  if (record && record.mechanism.pathParams.length <= m.pathParams.length + (onRecord ? 0 : 1)) return { how: m.method === "DELETE" ? "gone" : "record", mechanism: record.mechanism, fields: m.body };
  const base = onRecord ? m.path.replace(/\/\{\w+\}$/, "") : m.path, listed = others.find((x: any) => x.mechanism.path === base && x.mechanism.itemsAt !== undefined || x.mechanism.path === base && (x.output as Shape).type === "array");
  return listed ? { how: m.method === "DELETE" ? "gone" : "listed", mechanism: listed.mechanism, fields: m.body } : null;
}

/** The person's browser takes the run. One browser gets it: a second claim is refused, and the claim ends on its own. */
export const claim = app.mutation({
  access: "everywhere.operate",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const r = await mine(ctx, id), o = await ctx.db.get(operations, r.operationId), a = await ctx.db.get(applications, r.applicationId);
    if (r.status !== "ready") fail("FAILED_PRECONDITION", "It is not ready to run.");
    if (!o || !a || o.version !== r.operationVersion || o.stage === "DEPRECATED" || (r.purpose === "use" && o.stage !== "AVAILABLE")) {
      await ctx.db.patch(runs, id, { status: "failed", error: "The operation changed since this was asked for.", finishedAt: Date.now() });
      await advance(ctx, r.workflowRunId);
      return null;
    }
    await ctx.db.patch(runs, id, { status: "running", leaseUntil: Date.now() + LEASE });
    return { id, title: o.title, effect: o.effect, origin: a.origin, mechanism: o.mechanism as Mechanism, input: r.input as Record<string, unknown>, readBack: o.effect === "write" ? await readBack(ctx, o) : null };
  },
});

export const settle = app.mutation({
  access: "everywhere.operate",
  args: { id: s.string(), outcome: s.enum(["succeeded", "failed", "unknown"]), output: s.optional(s.unknown()), error: s.optional(s.string()), evidence: s.array(s.string(), { maxItems: 12 }), verified: s.optional(s.boolean()) },
  handler: async (ctx, a) => {
    const r = await mine(ctx, a.id), me = who(ctx), o = await ctx.db.get(operations, r.operationId);
    if (r.status !== "running") fail("FAILED_PRECONDITION", "It is not running.");
    let outcome = a.outcome, error = a.error?.slice(0, 600), output: any = redact(a.output ?? null);
    if (JSON.stringify(output ?? null).length > 300_000) { output = Array.isArray(output) ? output.slice(0, 50) : null; error ??= "Only part of the result was kept: it is larger than a run may store."; }
    const said = a.evidence.map((e) => String(e).slice(0, 200)).join(" ");
    if (o) {
      // The answer is compared here, not in the browser: an operation means what it was recorded to return.
      const wrong = outcome === "succeeded" ? mismatches(output, o.output as Shape) : [];
      if (wrong.length && r.effect === "read") { outcome = "failed"; error = `The application now answers differently: ${wrong.slice(0, 3).join("; ")}.`; }
      const at = { applicationId: r.applicationId, operationId: o.id, runId: r.id };
      if (outcome === "succeeded") {
        const checked = r.effect === "read" || a.verified === true;
        const patch: Record<string, unknown> = { failures: 0, ...((o.mechanism as Mechanism).kind === "http" && output ? { output: mergeShape(o.output as Shape, shapeOf(output)) } : {}) };
        if (r.purpose === "validate" && checked) {
          Object.assign(patch, { confidence: "high", validatedAt: Date.now(), ...(o.stage === "CANDIDATE" ? { stage: "VALIDATED" } : {}) });
          await record(ctx, me, { ...at, kind: "validated", summary: `Checked by running it. ${said} ${r.effect === "read" ? "What came back has the recorded structure." : "Reading it back showed the change."}` });
        } else if (r.purpose === "validate") await record(ctx, me, { ...at, kind: "not-validated", summary: `It ran, but nothing we know how to read could confirm the change, so it stays a candidate. ${said}` });
        else {
          if (checked) patch["validatedAt"] = Date.now();
          await record(ctx, me, { ...at, kind: "executed", summary: `${said}${r.effect === "write" ? (checked ? " Reading it back showed the change." : " The change was not confirmed by reading it back.") : ""}` });
        }
        await ctx.db.patch(operations, o.id, patch);
      } else {
        await record(ctx, me, { ...at, kind: outcome, summary: `${error ?? "It did not succeed."} ${said}` });
        const failures = o.failures + 1;
        await ctx.db.patch(operations, o.id, { failures });
        if (wrong.length && r.effect === "read") await demote(ctx, me, o, error!);
        else if (failures >= 3) await demote(ctx, me, o, "it failed three times in a row.");
      }
    }
    await ctx.db.patch(runs, r.id, { status: outcome, ...(output === null || output === undefined ? {} : { output }), ...(error ? { error } : {}), ...(r.effect === "write" ? { verified: a.verified === true } : {}), finishedAt: Date.now() });
    await advance(ctx, r.workflowRunId);
    return outcome;
  },
});

/** The person's open and recent runs, newest first: what is waiting for them, and what happened. */
export const list = app.query({
  access: "everywhere.read",
  handler: async (ctx) => {
    const all = await ctx.db.find(runs, { personId: who(ctx).id } as any, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 40 });
    return Promise.all(all.map(async (r) => { const o = await ctx.db.get(operations, r.operationId), a = await ctx.db.get(applications, r.applicationId); return { ...r, title: o?.title ?? "An operation no longer known", application: a?.name ?? "", origin: a?.origin ?? "" }; }));
  },
});

/** Ends what was left open, and drops results after a day: they are the applications' data, not ours to keep. */
async function tidy(ctx: any): Promise<void> {
  const now = Date.now();
  for (const status of OPEN) for (const r of await ctx.db.find(runs, { personId: who(ctx).id, status } as any)) {
    if (status === "running" ? (r.leaseUntil ?? 0) < now : now - r.createdAt > WAIT) {
      // A browser closed during a write may have sent it. A read, or something never started, certainly changed nothing.
      const end = status === "running" && r.effect === "write" ? "unknown" : status === "running" ? "failed" : "expired";
      await ctx.db.patch(runs, r.id, { status: end, error: end === "unknown" ? "The browser stopped before it could say what happened. Look in the application before trying again." : end === "failed" ? "The browser stopped before it finished." : "Nobody acted on it in time.", finishedAt: now });
      await advance(ctx, r.workflowRunId);
    }
  }
  // Emptied, not unset: a field cannot be removed from a stored record.
  for (const r of await ctx.db.find(runs, { personId: who(ctx).id } as any)) if (r.output && r.finishedAt && now - r.finishedAt > KEEP) await ctx.db.patch(runs, r.id, { output: "" });
  for (const q of await ctx.db.find(asks, { personId: who(ctx).id } as any)) if (q.expiresAt < now && Object.keys(q.shared as object).length) await ctx.db.patch(asks, q.id, { shared: {} });
  for (const w of await ctx.db.find(workflowRuns, { personId: who(ctx).id } as any)) if (w.finishedAt && now - w.finishedAt > KEEP && Object.keys(w.results as object).length) await ctx.db.patch(workflowRuns, w.id, { results: {} });
}
export const sweep = app.mutation({ access: "everywhere.operate", handler: async (ctx) => { await tidy(ctx); return null; } });
