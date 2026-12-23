/**
 * Carries out the workflows, step by step, on the server, with this deployment's own credentials (feltkit/sources.ts).
 * Deterministic: no model, no browser, nothing from the session in which the operations were discovered.
 *   - Reads run at once. Changes are listed exactly as they will be sent, and wait for a person with work.approve.
 *   - Each change is recorded before it is sent. One whose answer is lost is "unknown" and is never sent again.
 *   - What an API answers is compared with what was recorded when the operation was checked; if it differs, the run stops.
 */
import { fail, s } from "@feltdb/feltkit";
import { mismatches } from "../shared/discovery/shape.js";
import { inputsOf, match, same, type Definition, type Scope } from "../shared/workflow.js";
import { at } from "../shared/discovery/shape.js";
import { app, runs } from "./app.js";
import { blueprint, type Operation } from "./blueprint.js";
import { rules } from "./custom.js";
import "./sources.js";

interface Item { input: Record<string, unknown>; status: "waiting" | "sending" | "done" | "failed" | "unknown" | "refused" | "skipped"; output?: unknown; error?: string; verified?: boolean; /** The same fields as the record had them when approval was asked for. */ now?: Record<string, unknown> }
const LEASE = 60_000, operations = new Map(blueprint.operations.map((o) => [o.id, o])), message = (e: unknown) => String((e as Error)?.message ?? e).slice(0, 400);
/** This file's own internal functions, by name. */
const own = (ctx: any, f: string, args: object): Promise<any> => ctx.runMutation({ name: `work:${f}` }, args);

export const list = app.query({ access: "work.read", handler: (ctx) => ctx.db.find(runs, {}, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 30 }) });

export const begin = app.mutation({
  visibility: "internal", access: "work.run",
  args: { title: s.string(), definition: s.unknown(), input: s.unknown() },
  handler: (ctx, a) => ctx.db.insert(runs, { ...a, results: {}, step: 0, items: [], status: "ready", startedBy: ctx.auth.requirePrincipal().id, createdAt: Date.now() }),
});

/** One process works on a run at a time. A change that was being sent when the last one stopped may have happened. */
export const claim = app.mutation({
  visibility: "internal", access: "work.run", args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const r = (await ctx.db.get(runs, id)) ?? fail("NOT_FOUND", "No such run."), now = Date.now();
    if (!(r.status === "ready" || (r.status === "running" && (r.leaseUntil ?? 0) < now))) return null;
    const lost = (r.items as Item[]).some((i) => i.status === "sending");
    if (lost) { await ctx.db.patch(runs, id, { status: "unknown", items: (r.items as Item[]).map((i) => (i.status === "sending" ? { ...i, status: "unknown", error: "The application stopped before it had the answer." } : i.status === "waiting" ? { ...i, status: "skipped" } : i)), error: "It stopped while a change was being sent. Look in the application before starting again.", finishedAt: now }); return null; }
    await ctx.db.patch(runs, id, { status: "running", leaseUntil: now + LEASE });
    return { ...r, status: "running" };
  },
});

export const note = app.mutation({
  visibility: "internal", access: "work.run",
  args: { id: s.string(), patch: s.unknown() },
  handler: async (ctx, { id, patch }) => { await ctx.db.patch(runs, id, { leaseUntil: Date.now() + LEASE, ...(patch as object) }); return null; },
});

export const decide = app.mutation({
  visibility: "internal", access: "work.approve", args: { id: s.string(), approve: s.boolean() },
  handler: async (ctx, { id, approve }) => {
    const r = (await ctx.db.get(runs, id)) ?? fail("NOT_FOUND", "No such run.");
    if (r.status !== "awaiting_approval") fail("FAILED_PRECONDITION", "It is not waiting for approval.");
    await ctx.db.patch(runs, id, approve ? { status: "ready", approvedBy: ctx.auth.requirePrincipal().id } : { status: "stopped", error: "A person said no. Nothing was changed.", finishedAt: Date.now() });
    return null;
  },
});

async function call(ctx: any, o: Operation, input: Record<string, unknown>): Promise<unknown> {
  const out = await ctx.integrations.invoke(o.invoke, input), wrong = o.effect === "read" ? mismatches(out, o.output) : [];
  if (wrong.length) fail("FAILED_PRECONDITION", `${o.title}: the application now answers differently (${wrong.slice(0, 3).join("; ")}). Check it again in Everywhere and generate a new version.`);
  return out ?? null;
}

/** The record a change is about, as it is now, when a checked operation can read it: only the fields the change sends. */
async function current(ctx: any, o: Operation, input: Record<string, unknown>): Promise<Record<string, unknown> | null> {
  const get = blueprint.operations.find((x) => x.source === o.source && x.effect === "read" && x.path === o.path);
  if (!get || !o.pathParams.length || o.method === "DELETE") return null;
  try {
    const record = at(await call(ctx, get, Object.fromEntries(o.pathParams.map((p) => [p, input[p]]))), get.itemsAt) as Record<string, unknown> | null, sent = Object.keys(input).filter((k) => !o.pathParams.includes(k) && record && k in record);
    return sent.length ? Object.fromEntries(sent.map((k) => [k, record![k] ?? null])) : null;
  } catch { return null; }
}
/** True: reading the record back shows what was sent. Null: nothing can tell. */
async function confirmed(ctx: any, o: Operation, input: Record<string, unknown>): Promise<boolean | null> {
  const now = await current(ctx, o, input);
  return now && Object.keys(now).every((k) => same(now[k], input[k]));
}

async function proceed(ctx: any, id: string): Promise<string> {
  const r = await own(ctx, "claim", { id });
  if (!r) return id;
  const d = r.definition as Definition, results = r.results as Record<string, unknown>, scope = { $input: r.input, ...results } as Scope, set = (patch: object) => own(ctx, "note", { id, patch });
  const end = async (status: string, error?: string) => { await set({ status, results, ...(error ? { error } : {}), finishedAt: Date.now() }); return id; };
  let items = r.items as Item[];
  try {
    for (let n = r.step as number; n < d.steps.length; n++) {
      const step = d.steps[n]!, keep = (v: unknown) => { results[step.id] = v; scope[step.id] = v; };
      if (step.kind === "match") { keep(match(step, scope)); continue; }
      const o = operations.get(step.operation)!;
      if (o.effect === "read") {
        const outs: unknown[] = [];
        for (const input of inputsOf(step, scope)) outs.push(await call(ctx, o, input));
        keep(step.each ? outs : outs[0]); continue;
      }
      if (!items.length) {
        items = inputsOf(step, scope).map((input) => { const no = rules.refuse(o.id, input) ?? (mismatches(input, o.input, { strict: true })[0] || null); return no ? { input, status: "refused", error: no } : { input, status: "waiting" }; });
        if (!items.some((i) => i.status === "waiting")) { keep(items.map((i) => ({ input: i.input, error: i.error }))); items = []; continue; }
        for (const i of items.filter((x) => x.status === "waiting").slice(0, 50)) { const now = await current(ctx, o, i.input); if (now) i.now = now; }
        await set({ status: "awaiting_approval", results, step: n, items }); return id;
      }
      for (const item of items) {
        if (item.status !== "waiting") continue;
        item.status = "sending"; await set({ items });
        try { item.output = await call(ctx, o, item.input); item.status = "done"; }
        catch (e) {
          item.status = (e as { code?: string }).code === "OUTCOME_UNKNOWN" ? "unknown" : "failed"; item.error = message(e);
          for (const x of items) if (x.status === "waiting") x.status = "skipped";
          await set({ items }); return end(item.status, `${o.title}: ${item.error}`);
        }
        const shown = await confirmed(ctx, o, item.input); if (shown !== null) item.verified = shown;
        if (shown === false) { item.status = "unknown"; item.error = "It was accepted, but the record does not show it afterwards."; for (const x of items) if (x.status === "waiting") x.status = "skipped"; await set({ items }); return end("unknown", `${o.title}: ${item.error}`); }
        await set({ items });
      }
      keep(items.map(({ input, output, verified, now, error }) => ({ input, output: output ?? null, verified: verified ?? null, was: now ?? null, ...(error ? { error } : {}) }))); items = [];
      await set({ results, step: n + 1, items: [] });
    }
    return end("succeeded");
  } catch (e) { return end("failed", message(e)); }
}

export const start = app.action({
  access: "work.run", args: { workflow: s.optional(s.string()), operation: s.optional(s.string()), input: s.record(s.unknown()) },
  handler: async (ctx, a) => {
    const w = blueprint.workflows.find((x) => x.id === a.workflow), o = operations.get(a.operation ?? "");
    if (!w && !o) fail("NOT_FOUND", "No such workflow or operation.");
    const wrong = w ? w.definition.inputs.filter((i) => a.input[i] === undefined || a.input[i] === "").map((i) => `${i} is missing`) : mismatches(a.input, o!.input, { strict: true });
    if (wrong.length) fail("INVALID_ARGUMENT", `${wrong.join("; ")}.`);
    const definition: Definition = w?.definition ?? { inputs: [], steps: [{ id: "result", kind: "operation", operation: o!.id, input: a.input as never }] };
    return proceed(ctx, (await own(ctx, "begin", { title: w?.name ?? o!.title, definition, input: a.input })) as string);
  },
});
export const approve = app.action({ access: "work.approve", args: { id: s.string() }, handler: async (ctx, { id }) => { await own(ctx, "decide", { id, approve: true }); return proceed(ctx, id); } });
export const deny = app.action({ access: "work.approve", args: { id: s.string() }, handler: async (ctx, { id }) => { await own(ctx, "decide", { id, approve: false }); return id; } });
/** Picks up a run whose process stopped. */
export const resume = app.action({ access: "work.run", args: { id: s.string() }, handler: (ctx, { id }) => proceed(ctx, id) });
