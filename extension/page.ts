/**
 * The page script: runs in a site's pages only after the person allowed that site. It describes the page and the
 * requests the page makes, and carries out what the side panel asks, inside the application's own session. It holds no
 * Boundry session and never talks to a server of ours: everything goes to the side panel, and only when it asks.
 *
 * The page is not trusted. Nothing it says can start an action here: a page can only make its own description wrong.
 */
import { accessibleName, fillForm, known, outcomeOf, readForm, readTable, readText, snapshot, submitForm } from "../shared/discovery/dom.js";
import { entityNameOf } from "../shared/discovery/infer.js";
import { structural } from "../shared/discovery/page.js";
import { describeQuery, fillPath, isPrivatePath, templateOf } from "../shared/discovery/paths.js";
import { clip, isSensitiveName, redact } from "../shared/discovery/redact.js";
import { shapeOf } from "../shared/discovery/shape.js";
import type { RequestObservation } from "../shared/discovery/types.js";
import type { Collected, Outcome, PageRequest } from "../shared/protocol.js";

declare const chrome: { runtime: { id: string; sendMessage(m: unknown): Promise<unknown>; onMessage: { addListener(l: (m: PageRequest, sender: { id?: string; tab?: unknown }, respond: (r: unknown) => void) => boolean): void } } };

interface Raw { method: string; url: string; status: number; signed: boolean; started: number; request?: unknown; response?: unknown }

const loaded = window as unknown as { __everywherePage?: boolean };
if (window === window.top && !loaded.__everywherePage) {
  loaded.__everywherePage = true;
  start();
}

function start() {
  const pending: RequestObservation[] = [], waiting = new Set<() => void>();
  let last: { action: string; control: string; at: number } | null = null, changedAt = 0;

  // What the person did last: the control's name and role, never what they typed.
  const note = (action: string) => (e: Event) => {
    if (!e.isTrusted) return;
    const el = ((e as SubmitEvent).submitter ?? (e.target as Element | null))?.closest?.("a,button,input,select,textarea,form,[role=button],[role=tab],[role=menuitem],[role=row],tr");
    if (!el || isSensitiveName(el.getAttribute("name") ?? "") || (el as HTMLInputElement).type === "password") return;
    last = { action, control: controlName(el), at: Date.now() };
  };
  document.addEventListener("click", note("click"), { capture: true, passive: true });
  document.addEventListener("submit", note("submit"), { capture: true, passive: true });
  document.addEventListener("change", note("change"), { capture: true, passive: true });
  new MutationObserver(() => { changedAt = Date.now(); }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });

  document.addEventListener("everywhere:request", (e) => {
    let raw: Raw;
    try { raw = JSON.parse(String((e as CustomEvent).detail)) as Raw; } catch { return; }
    let url: URL;
    try { url = new URL(raw.url); } catch { return; }
    if (typeof raw.method !== "string" || typeof raw.status !== "number" || isPrivatePath(url.pathname)) return;
    // Only the application's own API: its site, or another host of the same domain.
    const site = (h: string) => h.split(".").slice(-2).join(".");
    if (url.origin !== location.origin && site(url.hostname) !== site(location.hostname)) return;
    const cause = last && raw.started - last.at >= 0 && raw.started - last.at < 1500 ? last : null, { path, params } = (learn(url.pathname, raw.response), templateOf(url.pathname, known));
    // The page needs a moment to show what it received.
    const add = () => {
      if (!waiting.delete(add)) return;
      const values = leaves(raw.response), shown = values.length ? document.body.innerText : "";
      pending.push({
        method: raw.method, origin: url.origin, path, pathParams: params, query: describeQuery(url.searchParams), status: raw.status,
        ...(raw.request !== undefined ? { request: shapeOf(raw.request) } : {}), ...(raw.response !== undefined ? { response: shapeOf(raw.response) } : {}),
        appAuth: raw.signed ? "header" : "browser",
        ...(cause ? { cause: { action: cause.action, control: clip(cause.control, 80), changedPage: changedAt >= raw.started } } : {}),
        ...(values.length ? { shown: { values: values.length, visible: values.filter((v) => shown.includes(v)).length } } : {}),
      });
      if (pending.length > 60) pending.shift();
    };
    waiting.add(add); setTimeout(add, 400);
  });

  const collect = () => { const page = snapshot(document); return { page: structural(page), requests: pending.splice(0) }; };
  // What was seen just before the person moves on goes to the panel if one is open, and is dropped if not.
  addEventListener("pagehide", () => {
    for (const add of [...waiting]) add();
    if (pending.length) void Promise.resolve(chrome.runtime.sendMessage({ type: "everywhere.leaving", batch: collect() })).catch(() => undefined);
  });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    // Extension pages only: a message with a tab comes from a page script, and pages cannot send here at all.
    if (sender.id !== chrome.runtime.id || sender.tab || typeof message?.type !== "string" || !message.type.startsWith("everywhere.")) return false;
    void answer(message).then(respond, (error: unknown) => respond({ outcome: "failed", error: clip((error as Error).message, 300), evidence: [] } satisfies Outcome));
    return true;
  });

  async function answer(m: PageRequest): Promise<unknown> {
    if ("origin" in m && m.origin !== location.origin) return { outcome: "failed", error: "This tab moved to another site.", evidence: [] } satisfies Outcome;
    switch (m.type) {
      case "everywhere.ping": return { ready: true, path: templateOf(location.pathname, known).path };
      case "everywhere.collect": {
        const page = snapshot(document), id = templateOf(location.pathname, known).values.at(-1);
        return { title: page.heading || page.title, batch: collect(), record: id ? { entity: entityNameOf(page.path) ?? "record", id: clip(id, 80), label: page.heading } : null } satisfies Collected;
      }
      case "everywhere.read": return { text: readText(document), tables: snapshot(document).tables.slice(0, 3).map((t) => ({ title: t.title, rows: readTable(document, t.key, 40) ?? [] })) };
      case "everywhere.table": {
        const rows = readTable(document, m.table);
        return (rows ? { outcome: "succeeded", output: rows, evidence: [`Read ${rows.length} rows from the page at ${templateOf(location.pathname, known).path}.`] }
          : { outcome: "failed", error: "The table is no longer on this page.", evidence: [] }) satisfies Outcome;
      }
      case "everywhere.http": return http(m);
      case "everywhere.form.read": return { values: readForm(document, m.form, m.fields) };
      case "everywhere.form.fill": return { problems: fillForm(document, m.form, m.values) };
      case "everywhere.form.submit": return submitForm(document, m.form, m.submit);
      case "everywhere.form.outcome": return outcomeOf(document, m.form);
    }
  }
}

/** What a control is called. In a list of records, or on a link to one, that is the record's name: data, so left out. */
function controlName(el: Element): string {
  if (el.closest("tr,[role=row],[role=option],[role=listitem]")) return "a row of a list";
  const link = el.closest("a[href]")?.getAttribute("href");
  if (link && templateOf(new URL(link, location.href).pathname, known).values.length) return "a link to a record";
  return accessibleName(el).slice(0, 80) || el.tagName.toLowerCase();
}

/** The identifiers in an answer, tied to the collection it was asked of. */
function learn(pathname: string, response: unknown): void {
  const parts = pathname.split("/").filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } }), last = parts.at(-1), idOf = (r: any) => r?.id ?? r?._id ?? r?.uuid;
  if (!last || !response || typeof response !== "object") return;
  const list = Array.isArray(response) ? response : Object.values(response).find((v) => Array.isArray(v) && v[0] && typeof v[0] === "object") as unknown[] | undefined;
  if (list) for (const r of list.slice(0, 500)) known.learn(last, idOf(r));
  for (const r of [response, ...Object.values(response)]) if (parts.length > 1 && r && typeof r === "object" && !Array.isArray(r) && String(idOf(r)) === last) known.learn(parts.at(-2)!, last);
}

/** Short, distinctive values of a response, to look for on screen. They are compared here and dropped. */
function leaves(value: unknown, out: string[] = []): string[] {
  if (out.length >= 40) return out;
  if (typeof value === "string") { if (value.length >= 4 && value.length <= 60 && !out.includes(value) && !/^\d{4}-\d\d-\d\dT/.test(value)) out.push(value); }
  else if (Array.isArray(value)) for (const v of value.slice(0, 20)) leaves(v, out);
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) if (!isSensitiveName(k)) leaves(v, out);
  return out;
}

/** One request, exactly as described, in the application's own session in this browser. */
async function http({ origin, mechanism: op, input }: Extract<PageRequest, { type: "everywhere.http" }>): Promise<Outcome> {
  const url = new URL(fillPath(op.path, input), op.origin), write = op.method !== "GET";
  for (const name of op.query) if (input[name] !== undefined && input[name] !== null) url.searchParams.set(name, String(input[name]));
  const body = write && op.body.length ? JSON.stringify(Object.fromEntries(op.body.filter((k) => input[k] !== undefined).map((k) => [k, input[k]]))) : undefined;
  const what = `${op.method} ${op.path}`;
  let res: Response;
  try {
    res = await fetch(url, { method: op.method, credentials: url.origin === origin ? "same-origin" : "include", redirect: "manual", signal: AbortSignal.timeout(20000), headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body } : {}) });
  } catch (error) {
    return { outcome: write ? "unknown" : "failed", error: `${what}: no answer (${clip((error as Error).message, 120)}).`, evidence: [] };
  }
  const evidence = [`${what} answered ${res.status || "with a redirect"}.`];
  if (res.type === "opaqueredirect") return { outcome: "failed", error: "The application answered with a redirect. You may need to sign in to it again.", evidence };
  const text = await res.text().catch(() => null);
  if (text === null) return { outcome: write ? "unknown" : "failed", error: `${what}: no answer (it was cut off).`, evidence };
  const json = ((): unknown => { try { return text ? JSON.parse(text) : null; } catch { return undefined; } })();
  if (!res.ok) {
    const why = clip((json as { message?: string; error?: string | { message?: string }; errors?: Array<{ message?: string }>; detail?: string } | undefined)?.message ?? (json as any)?.errors?.[0]?.message ?? (json as any)?.error?.message ?? (json as any)?.error ?? (json as any)?.detail ?? "", 200);
    // The application refused (4xx): nothing happened. A server error during a write may have come after the change.
    return { outcome: write && res.status >= 500 ? "unknown" : "failed", error: res.status === 401 || res.status === 403 ? `You are not allowed to do this in the application (${res.status})${why ? `: ${why}` : "."}` : `The application answered ${res.status}${why ? `: ${why}` : "."}`, evidence };
  }
  if (json === undefined) return { outcome: write ? "unknown" : "failed", error: "The application did not answer with JSON.", evidence };
  return { outcome: "succeeded", output: redact(json), evidence };
}
