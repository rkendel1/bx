/**
 * Carries out one claimed run in the person's own browser, step by step, with no judgment of its own: the server decided
 * what may run and with which input, and decides what the answer means. A write is followed by a read of the same record.
 */
import { at } from "../shared/discovery/shape";
import type { Mechanism } from "../shared/discovery/types";
import { fillPath } from "../shared/discovery/paths";
import type { Outcome, PageRequest } from "../shared/protocol";
import { same } from "../shared/workflow";
import type { Bridge } from "./browser";

export interface Job { id: string; title: string; effect: "read" | "write"; origin: string; mechanism: Mechanism; input: Record<string, unknown>; readBack: { how: "record" | "gone" | "listed"; mechanism: Mechanism; fields: string[] } | null }
type Http = Extract<Mechanism, { kind: "http" }>;

export async function perform(b: Bridge, job: Job): Promise<Outcome> {
  if (!(await b.allowed(job.origin))) return { outcome: "failed", error: `This browser may not use ${job.origin}. Allow it under Trust first.`, evidence: [] };
  const m = job.mechanism;
  try {
    if (m.kind === "http") return await onSite(b, job.origin, (tab) => http(b, tab, job, m));
    return await inNewTab(b, job.origin + fillPath(m.path, job.input) + (m.kind === "table" ? query(m.query, job.input) : ""), job.origin, (tab) => (m.kind === "table" ? b.ask<Outcome>(tab, { type: "everywhere.table", origin: job.origin, table: m.table }) : form(b, tab, job, m)));
  } catch (error) {
    return { outcome: "failed", error: (error as Error).message, evidence: [] };
  }
}

const query = (names: string[], input: Record<string, unknown>) => {
  const q = new URLSearchParams(names.filter((n) => input[n] !== undefined && input[n] !== "").map((n) => [n, String(input[n])]));
  return q.size ? `?${q}` : "";
};

/** In a page of the application that is already open, or a background tab opened for this and closed after. */
async function onSite<T>(b: Bridge, origin: string, f: (tab: number) => Promise<T>): Promise<T> {
  for (const t of await b.tabs.query({})) {
    if (t.id && t.url && new URL(t.url).origin === origin && (await b.ask<{ ready?: boolean } | undefined>(t.id, { type: "everywhere.ping" }).catch(() => undefined))?.ready) return f(t.id);
  }
  return inNewTab(b, `${origin}/`, origin, f);
}

async function inNewTab<T>(b: Bridge, url: string, origin: string, f: (tab: number) => Promise<T>): Promise<T> {
  const tab = (await b.tabs.create({ url, active: false })).id!;
  try {
    const now = await b.ready(tab);
    if (new URL(now.url!).origin !== origin) throw new Error("The application sent the browser elsewhere. You may need to sign in to it.");
    return await f(tab);
  } finally { await b.tabs.remove(tab).catch(() => undefined); }
}

async function http(b: Bridge, tab: number, job: Job, m: Http): Promise<Outcome> {
  const send = (mechanism: Http, input: Record<string, unknown>) => b.ask<Outcome>(tab, { type: "everywhere.http", origin: job.origin, mechanism, input } satisfies PageRequest);
  // Once a write is on its way, a lost answer means it may have happened.
  const done = await send(m, job.input).catch((e): Outcome => ({ outcome: job.effect === "write" ? "unknown" : "failed", error: `The page went away before it answered (${(e as Error).message}).`, evidence: [] }));
  if (done.outcome !== "succeeded" || job.effect === "read" || !job.readBack) return done;

  const { how, mechanism, fields } = job.readBack as typeof job.readBack & { mechanism: Http };
  const written = (at(done.output, m.itemsAt) ?? done.output) as Record<string, unknown> | null, idParam = mechanism.pathParams.at(-1) ?? m.pathParams.at(-1);
  const id = idParam !== undefined && job.input[idParam] !== undefined ? job.input[idParam] : written?.["id"] ?? written?.["_id"] ?? written?.["uuid"];
  const back = await send({ ...mechanism, query: [] }, { ...job.input, ...(idParam && id !== undefined ? { [idParam]: id } : {}) }).catch(() => null);
  if (!back) return done;
  const evidence = [...done.evidence, ...back.evidence.map((e) => `Read back: ${e}`)];
  const find = () => { const v = at(back.output, mechanism.itemsAt); return Array.isArray(v) ? v.find((r) => same((r as any)?.id ?? (r as any)?._id ?? (r as any)?.uuid, id)) : v; };
  if (how === "gone") return { ...done, evidence, verified: back.outcome === "failed" ? back.evidence.some((e) => /answered (404|410)/.test(e)) : Array.isArray(at(back.output, mechanism.itemsAt)) && !find() };
  const record = back.outcome === "succeeded" ? (find() as Record<string, unknown> | undefined) : undefined, compared = fields.filter((f) => job.input[f] !== undefined && record && f in record);
  const wrong = compared.filter((f) => typeof job.input[f] === "object" ? JSON.stringify(job.input[f]) !== JSON.stringify(record![f]) : !same(job.input[f], record![f]));
  // Some applications answer "done" to a change they did not make. What the record shows is what counts.
  const missing = back.outcome === "succeeded" ? !record : back.evidence.some((x) => /answered (403|404|410)/.test(x));
  if (missing || wrong.length) return { ...done, outcome: "unknown", evidence, verified: false, error: missing ? "The application accepted it, but the record cannot be found afterwards." : `The application accepted it, but afterwards the record does not show ${wrong.join(", ")} as sent.` };
  return { ...done, evidence: [...evidence, ...(compared.length ? [`The record shows ${compared.join(", ")} as sent.`] : [])], verified: compared.length > 0 };
}

async function form(b: Bridge, tab: number, job: Job, m: Extract<Mechanism, { kind: "form" }>): Promise<Outcome> {
  const at = { origin: job.origin, form: m.form }, values = Object.fromEntries(m.fields.filter((f) => job.input[f] !== undefined).map((f) => [f, job.input[f]])), evidence: string[] = [];
  const { problems } = await b.ask<{ problems: string[] }>(tab, { type: "everywhere.form.fill", ...at, values });
  if (problems.length) return { outcome: "failed", error: `The form could not be filled: ${problems.join("; ")}. Nothing was sent.`, evidence };
  const sent = await b.ask<{ ok: boolean; problems?: string[] }>(tab, { type: "everywhere.form.submit", ...at, submit: m.submit }).catch(() => ({ ok: true })); // The page may be gone already: it was submitted.
  if (!sent.ok) return { outcome: "failed", error: `The application’s form would not submit: ${(sent as { problems?: string[] }).problems?.join("; ")}. Nothing was sent.`, evidence };
  evidence.push(`Filled in ${Object.keys(values).length} field${Object.keys(values).length === 1 ? "" : "s"} and pressed “${m.submit}”.`);
  await new Promise((r) => setTimeout(r, 700));
  let landed: { location: string; errors: string[]; message: string | null; formStillThere: boolean };
  try { await b.ready(tab); landed = await b.ask(tab, { type: "everywhere.form.outcome", ...at }); } catch { return { outcome: "unknown", error: "The application did not show what happened after the form was sent.", evidence }; }
  if (landed.errors.length) return { outcome: "failed", error: `The application refused it: ${landed.errors.slice(0, 4).join("; ")}`, evidence };
  if (landed.message) evidence.push(`The application said: “${landed.message}”`);
  const output = { location: landed.location, message: landed.message };

  // Read it back: the record's own form for an edit; the page it led to for something new.
  let verified = false;
  if (m.pathParams.length) {
    await b.tabs.update(tab, { url: job.origin + fillPath(m.path, job.input) });
    await new Promise((r) => setTimeout(r, 400));
    const now = await b.ready(tab).then(() => b.ask<{ values: Record<string, unknown> | null }>(tab, { type: "everywhere.form.read", ...at, fields: Object.keys(values) })).catch(() => null);
    const wrong: string[] | null = now?.values ? Object.keys(values).filter((f) => !same(now.values![f], values[f])) : null;
    if (wrong?.length) return { outcome: "unknown", output, evidence, verified: false, error: `The application took the form, but opened again it does not show ${wrong.join(", ")} as sent.` };
    if (wrong) { verified = true; evidence.push("Opened again, the form shows what was sent."); }
  } else if (!landed.formStillThere) {
    const page = await b.read(tab).catch(() => null), first = Object.values(values).find((v) => typeof v === "string" && v.length >= 3) as string | undefined;
    // Its own message is not enough: the new record must be in what the application lists.
    if (page && first && JSON.stringify((page.tables as Array<{ rows: unknown }>).map((t) => t.rows)).includes(JSON.stringify(first).slice(1, -1))) { verified = true; evidence.push(`The list it led to has “${first.slice(0, 60)}”.`); }
  }
  return { outcome: "succeeded", output, evidence, verified };
}
