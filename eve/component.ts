/**
 * Org EVE's connector. It sends people's questions to Org EVE, and answers what Org EVE asks while it works on them. It
 * decides nothing: an invocation runs only after Org EVE confirms it issued exactly that one, and then only as far as the
 * question it names allows (feltkit/asks.ts), as `component:eve`, whose role can do nothing else.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineComponent, type ComponentWorkItem } from "@feltdb/feltkit/server";
import { CONTRACT, capabilities, manifest, message, type CapabilityId } from "./capabilities.js";
import { call, digest, EveError, parseConnection, type Connection } from "./connection.js";

interface Invocation { contract: string; type: string; invocationId: string; capability: { id: CapabilityId; version: number }; input: Record<string, any>; deadline?: number }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SETTLING = ["ready", "running"];

export default defineComponent(async (ctx) => {
  let connection: Connection | null = null, problem: string | null = null, stopped = false, reached: boolean | null = null;
  try { connection = parseConnection(await ctx.credential("org-eve")); } catch (error) { problem = `The Org EVE connection cannot be used: ${(error as Error).message}.`; ctx.log.error(problem); }

  const seen = new Map<string, unknown>();
  const act = (name: string, args: object) => ctx.call(name, args, { tenant: connection!.workspace });

  /** A read is worth waiting for: the person's browser usually has it within seconds. */
  const settled = async (ask: string, first: any, until: number) => { let r = first; while (SETTLING.includes(r.status) && Date.now() < until) { await sleep(700); r = await act("asks:run", { ask, run: r.run }); } return r; };

  const run: Record<CapabilityId, (i: Record<string, any>, invocationId: string) => Promise<any>> = {
    "everywhere.context.read": (i) => act("asks:context", { ask: i.ask }),
    "everywhere.records.read": async (i, key) => settled(i.ask, await act("asks:request", { ask: i.ask, operation: i.operation, input: i.input, effect: "read", key }), Date.now() + 30_000),
    "everywhere.change.propose": (i, key) => act("asks:request", { ask: i.ask, operation: i.operation, input: i.input, reason: i.reason, effect: "write", key }),
    "everywhere.workflow.start": (i) => act("asks:workflow", { ask: i.ask, workflow: i.workflow, input: i.input }),
    "everywhere.run.read": async (i) => settled(i.ask, await act("asks:run", { ask: i.ask, run: i.run }), Date.now() + 20_000),
  };

  async function invoked(b: Invocation) {
    const answer = (x: object) => ({ contract: CONTRACT, invocationId: b.invocationId, ...x });
    const no = (code: string, text: string) => answer({ ok: false, error: { code, message: text } });
    if (!connection) return no("UNAVAILABLE", "Everywhere is not connected to an Org EVE.");
    const cap = capabilities.find((c) => c.id === b.capability?.id && c.version === b.capability?.version);
    if (!cap) return no("NOT_FOUND", "Everywhere offers no such capability.");
    if (seen.has(b.invocationId)) return no("ALREADY_EXECUTED", "This invocation already ran.");
    seen.set(b.invocationId, true);
    if (seen.size > 5000) seen.delete(seen.keys().next().value!);
    try { await call(connection, "eve.invocations.verify", { invocationId: b.invocationId, capability: { id: cap.id, version: cap.version }, inputDigest: digest(b.input) }); }
    catch (error) { return no(error instanceof EveError && error.code === "UNREACHABLE" ? "UNAVAILABLE" : "UNAUTHORIZED", `Org EVE did not confirm this invocation: ${(error as Error).message}`); }
    try {
      const output = await run[cap.id](b.input, b.invocationId);
      return answer({ ok: true, output, evidence: { ref: `everywhere:${output?.run ? `run/${output.run}` : "question"}` } });
    } catch (error) { return no(String((error as any).code ?? "FAILED"), (error as Error).message.slice(0, 500)); }
  }

  /** One question: sent once, then followed until EVE has answered. */
  async function ask(item: ComponentWorkItem) {
    const askId = String(item.input["askId"]), tell = (x: object) => ctx.call("asks:progress", { askId, ...x }, { tenant: item.tenantId! });
    if (!connection || item.tenantId !== connection.workspace) {
      return ctx.work.finish(item, { outcome: "failed", error: { code: "UNAVAILABLE", message: "This workspace is not connected to Org EVE." } });
    }
    const q = await ctx.call("asks:forWork", { askId }, { tenant: item.tenantId! });
    if (!q || q.status === "answered" || q.status === "failed") return ctx.work.finish(item, { outcome: "done" });
    try {
      const sent = await call<{ session: { id: string }; run: string }>(connection, "eve.work.request", { message: message(q.text, q.handle), ...(q.session ? { session: q.session } : {}), reference: `everywhere/${askId}`, idempotencyKey: `everywhere-${askId}` });
      reached = true;
      await tell({ status: "working", session: sent.session.id });
      for (const until = Date.now() + 15 * 60_000; Date.now() < until && !stopped; await sleep(1500)) {
        const r = await call<{ run?: { status: string; reply?: string } }>(connection, "eve.work.read", { session: sent.session.id, run: sent.run }).catch((e) => { if (e instanceof EveError && e.code === "UNREACHABLE") return { run: undefined }; throw e; });
        if (r.run?.status === "completed") { await tell({ status: "answered", answer: r.run.reply || "Org EVE finished without an answer." }); return ctx.work.finish(item, { outcome: "done", receipt: { session: sent.session.id, run: sent.run } }); }
        if (r.run?.status === "failed" || r.run?.status === "cancelled") throw new EveError("FAILED", `Org EVE’s work ${r.run.status}.`);
      }
      if (stopped) return; // The lease ends and the next process picks it up; the same idempotency key finds the same work.
      throw new EveError("TIMEOUT", "Org EVE did not finish in 15 minutes.");
    } catch (error) {
      const e = error as Error & { code?: string };
      if (e.code === "UNREACHABLE" && item.attempt < 3) { reached = false; return ctx.work.finish(item, { outcome: "retry", error: { code: e.code, message: e.message }, retryInMs: 5000 }); }
      await tell({ status: "failed", answer: e.message.slice(0, 500) });
      return ctx.work.finish(item, { outcome: "failed", error: { code: e.code ?? "FAILED", message: e.message } });
    }
  }

  /** Says hello until it is answered, then twice a day: that check-in is what tells the workspace it can ask. */
  const greet = (async () => {
    while (!stopped && connection) {
      let next = 15_000;
      try {
        const h = await call<{ organization?: string | { name?: string }; credential?: { expiresAt?: number | string } }>(connection, "eve.connections.hello", { application: "FeltKit Everywhere", version: "0.1.0" });
        const e = h.credential?.expiresAt;
        await act("asks:present", { organization: String(typeof h.organization === "object" ? h.organization?.name : h.organization ?? "Org EVE").slice(0, 200), address: connection.url, ...(e ? { expiresAt: new Date(e).toISOString() } : {}) });
        if (reached !== true) ctx.log.info(`Connected to Org EVE at ${connection.url}.`);
        reached = true; next = 12 * 3_600_000;
      } catch (error) { if (reached !== false) ctx.log.warn(`Org EVE: ${(error as Error).message}`); reached = false; }
      for (const until = Date.now() + next; !stopped && Date.now() < until; ) await sleep(500);
    }
  })();

  const busy = new Set<Promise<unknown>>();
  const loop = (async () => {
    while (!stopped) {
      try {
        if (busy.size < 8) for (const item of await ctx.work.claim({ kinds: ["ask"], limit: 4, leaseMs: 20 * 60_000 })) {
          const p: Promise<unknown> = ask(item).catch((e) => ctx.log.error(`ask: ${(e as Error).message}`)).finally(() => busy.delete(p));
          busy.add(p);
        }
      } catch (error) { ctx.log.error(`work: ${(error as Error).message}`); }
      await sleep(1000);
    }
  })();

  const publicUrl = (req: IncomingMessage) => {
    const set = process.env["FELTKIT_PUBLIC_URL"];
    return (set ?? `http://${req.headers.host}`).replace(/\/$/, "");
  };
  const json = (res: ServerResponse, status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };

  return {
    async request(req, res) {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      if (req.method === "GET" && path === "/eve/manifest.json") return json(res, 200, manifest(publicUrl(req), "0.1.0"));
      if (req.method !== "POST" || path !== "/eve/invoke") return json(res, 404, { error: "Not found" });
      let text = "";
      for await (const chunk of req) { text += chunk; if (text.length > 100_000) return json(res, 413, { error: "Too large" }); }
      let body: Invocation;
      try { body = JSON.parse(text) as Invocation; } catch { return json(res, 400, { error: "Not JSON" }); }
      if (body.contract !== CONTRACT || body.type !== "invocation" || typeof body.invocationId !== "string") return json(res, 400, { error: "Not an invocation" });
      return json(res, 200, await invoked(body));
    },
    health: () => (problem ? { state: "failed", detail: problem } : !connection ? { state: "unconfigured", detail: "Set the org-eve credential to answer questions." } : reached === false ? { state: "degraded", detail: "Org EVE does not answer." } : { state: "ready" }),
    async close() { stopped = true; await Promise.race([Promise.all([loop, greet, ...busy]), sleep(4000)]); },
  };
});
