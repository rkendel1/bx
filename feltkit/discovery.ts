/**
 * What browsers observed, merged into what the workspace knows. The browser says what it saw; this decides what that
 * supports. Observations add knowledge and can withdraw trust. They never grant it: nothing here makes an operation usable.
 */
import { fail, s } from "@feltdb/feltkit";
import { drafts } from "../shared/discovery/infer.js";
import { clip, isSensitiveName } from "../shared/discovery/redact.js";
import { structural, TITLE_PARTS } from "../shared/discovery/page.js";
import { cleanShape, mergeShape } from "../shared/discovery/shape.js";
import type { ObservationBatch, OperationDraft, PageSnapshot, RequestObservation, Shape } from "../shared/discovery/types.js";
import { app, applications, entities, operations, pages } from "./app.js";
import { bounded, demote, originOf, record, unique, who } from "./_lib.js";

const list = (v: unknown, max: number): any[] => (Array.isArray(v) ? v.slice(0, max) : []);
const path = (v: unknown) => { const p = clip(v, 500); return p.startsWith("/") ? p : fail("INVALID_ARGUMENT", "A page has a path."); };
const word = (v: unknown, of: readonly string[], otherwise: string) => (of.includes(String(v)) ? String(v) : otherwise);

/** The batch rebuilt from its known parts. What a page wrote stays text; nothing unknown is stored. */
function clean(b: ObservationBatch): ObservationBatch {
  const p = b.page ?? ({} as PageSnapshot);
  const field = (f: any) => ({ name: clip(f?.name, 80), label: clip(f?.label), type: word(f?.type, ["text", "number", "boolean", "date", "choice", "multi", "longtext", "email", "url", "file", "hidden", "password"], "text"), required: f?.required === true, ...(f?.options ? { options: list(f.options, 50).map((o) => clip(o, 80)) } : {}), ...(f?.sensitive || isSensitiveName(String(f?.name)) ? { sensitive: true as const } : {}) });
  return {
    page: {
      origin: originOf(String(p.origin)), path: path(p.path), title: clip(p.title), heading: clip(p.heading), kind: word(p.kind, ["list", "detail", "form", "other"], "other") as PageSnapshot["kind"],
      landmarks: list(p.landmarks, 12).map((l) => clip(l, 40)),
      navigation: list(p.navigation, 60).map((n) => ({ label: clip(n?.label), path: path(n?.path) })),
      forms: list(p.forms, 20).map((f) => ({ key: clip(f?.key, 60), title: clip(f?.title), method: word(f?.method, ["GET", "POST", "NONE"], "NONE") as "GET", action: path(f?.action), fields: list(f?.fields, 80).map(field), submits: list(f?.submits, 6).map((x) => clip(x)) })),
      tables: list(p.tables, 10).map((t) => ({ key: clip(t?.key, 60), title: clip(t?.title), columns: list(t?.columns, 40).map((c) => clip(c, 60)), rows: Math.max(0, Math.min(1e6, Number(t?.rows) || 0)), ...(t?.rowPath ? { rowPath: path(t.rowPath) } : {}) })),
      controls: list(p.controls, 60).map((c) => ({ name: clip(c?.name), role: clip(c?.role, 30) })),
    },
    requests: list(b.requests, 60).map((r): RequestObservation => ({
      method: word(r?.method, ["GET", "POST", "PUT", "PATCH", "DELETE"], "OTHER"), origin: originOf(String(r?.origin)), path: path(r?.path),
      pathParams: list(r?.pathParams, 8).map((x) => clip(x, 40)).filter((x) => /^\w+$/.test(x)),
      query: list(r?.query, 30).map((x) => ({ name: clip(x?.name, 60), type: word(x?.type, ["string", "integer", "boolean"], "string") as "string", role: word(x?.role, ["page", "limit", "search", "sort", "filter"], "filter") as "filter" })),
      status: Number(r?.status) || 0, ...(r?.request ? { request: cleanShape(r.request) } : {}), ...(r?.response ? { response: cleanShape(r.response) } : {}),
      appAuth: r?.appAuth === "header" ? "header" : "browser",
      ...(r?.cause ? { cause: { action: word(r.cause.action, ["click", "submit", "change"], "click"), control: clip(r.cause.control, 80), changedPage: r.cause.changedPage === true } } : {}),
      ...(r?.shown ? { shown: { values: Number(r.shown.values) || 0, visible: Number(r.shown.visible) || 0 } } : {}),
    })),
  };
}

const structureOf = (p: PageSnapshot) => ({ heading: p.heading, landmarks: p.landmarks, forms: p.forms, tables: p.tables.map(({ rows: _, ...t }) => t), controls: p.controls });

/** What a page's structure lost or gained, in words. Row counts and headings are content, not structure. */
function pageChanges(before: any, after: any): string[] {
  const out: string[] = [], names = (l: any[], f: string) => (l ?? []).map((x) => x[f] as string).filter(Boolean);
  const diff = (what: string, a: string[], b: string[]) => { for (const x of a) if (!b.includes(x)) out.push(`${what} “${x}” was removed`); for (const x of b) if (!a.includes(x)) out.push(`${what} “${x}” was added`); };
  for (const t of after.tables ?? []) { const old = (before.tables ?? []).find((x: any) => x.key === t.key); if (old) diff("column", old.columns, t.columns); }
  for (const f of after.forms ?? []) { const old = (before.forms ?? []).find((x: any) => x.key === f.key); if (old) diff("field", names(old.fields, "name"), names(f.fields, "name")); }
  return out.slice(0, 12);
}

/** Structure that a table or form operation relies on and the page no longer has. */
function broken(old: any, next: OperationDraft): string | null {
  const a = old.mechanism, b = next.mechanism;
  if (a.kind === "table" && b.kind === "table") { const gone = a.columns.filter((c: string) => !b.columns.includes(c)); return gone.length ? `its page no longer has the column ${gone.map((c: string) => `“${c}”`).join(", ")}` : null; }
  if (a.kind === "form" && b.kind === "form") {
    const gone = a.fields.filter((c: string) => !b.fields.includes(c)), needed = (next.input.required ?? []).filter((r) => !((old.input as Shape).required ?? []).includes(r));
    if (gone.length) return `its form no longer has the field ${gone.map((c: string) => `“${c}”`).join(", ")}`;
    if (needed.length) return `its form now requires ${needed.map((c) => `“${c}”`).join(", ")}`;
    if (a.submit !== b.submit) return `its button is now “${b.submit}”`;
  }
  return null;
}

const mergeMechanism = (a: any, b: any) => (a.kind === "http" && b.kind === "http" ? { ...a, query: unique([...a.query, ...b.query]), body: unique([...a.body, ...b.body]), ...(b.itemsAt !== undefined ? { itemsAt: b.itemsAt } : {}) } : b);
/** Inputs seen across observations: a required one stays required only while every observation carried it. */
const mergeInput = (a: Shape, b: Shape): Shape => mergeShape(a, b);

export const observe = app.mutation({
  access: "everywhere.observe",
  args: { batch: s.unknown() },
  returns: s.object({ applicationId: s.string(), stage: s.string(), changes: s.array(s.string()) }),
  retry: { sequenceConflicts: 3 },
  handler: async (ctx, args) => {
    const me = who(ctx), now = Date.now(), { page: sent, requests } = clean(bounded(args.batch as ObservationBatch, 600_000, "The observation")), page = structural(sent), changes: string[] = [];
    let [known] = await ctx.db.find(applications, { origin: page.origin });
    if (!known) {
      const name = clip(page.title.split(TITLE_PARTS).at(-1) || new URL(page.origin).hostname, 80);
      const id = await ctx.db.insert(applications, { origin: page.origin, name, stage: "DISCOVERED", navigation: page.navigation, discoveredBy: me, discoveredAt: now, observedAt: now });
      await record(ctx, me, { applicationId: id, kind: "observed", summary: `First seen at ${page.path}. It has ${page.navigation.length} navigation links on that page.` });
      known = (await ctx.db.get(applications, id))!;
    }
    const applicationId = known.id, structure = structureOf(page);

    const [oldPage] = await ctx.db.find(pages, { applicationId, path: page.path });
    if (!oldPage) await ctx.db.insert(pages, { applicationId, path: page.path, title: page.heading || (page.path.includes("{") ? "One record" : page.title), kind: page.kind, structure, version: 1, observedAt: now });
    else {
      const changed = pageChanges(oldPage.structure, structure);
      if (changed.length) { changes.push(...changed.map((c) => `${page.path}: ${c}`)); await record(ctx, me, { applicationId, kind: "changed", summary: `${page.path}: ${changed.join("; ")}.` }); }
      await ctx.db.patch(pages, oldPage.id, { title: page.heading || (page.path.includes("{") ? "One record" : page.title), kind: page.kind, structure, version: oldPage.version + (changed.length ? 1 : 0), observedAt: now });
    }

    const found = drafts(page, requests);
    // Several observations of one entity or operation in a batch are merged before they are stored.
    const things = new Map<string, any>();
    for (const e of found.entities) {
      const had = things.get(e.name);
      things.set(e.name, had ? { ...had, fields: mergeFields(had.fields, e.fields), identifier: had.identifier ?? e.identifier, relationships: [...had.relationships, ...e.relationships] } : e);
    }
    for (const e of things.values()) {
      const [old] = await ctx.db.find(entities, { applicationId, name: e.name });
      const relationships = (all: any[]) => all.filter((r, i) => all.findIndex((x) => x.field === r.field) === i);
      if (!old) await ctx.db.insert(entities, { applicationId, name: e.name, fields: e.fields, ...(e.identifier ? { identifier: e.identifier } : {}), relationships: relationships(e.relationships), observations: 1, observedAt: now });
      else await ctx.db.patch(entities, old.id, { fields: mergeFields(old.fields as any, e.fields), ...(old.identifier ?? e.identifier ? { identifier: old.identifier ?? e.identifier } : {}), relationships: relationships([...(old.relationships as any[]), ...e.relationships]), observations: old.observations + 1, observedAt: now });
    }

    const byKey = new Map<string, { draft: OperationDraft; from: RequestObservation[]; count: number }>();
    for (const { draft, from } of found.operations) {
      const had = byKey.get(draft.key);
      if (had) { had.draft = { ...had.draft, mechanism: mergeMechanism(had.draft.mechanism, draft.mechanism), input: mergeInput(had.draft.input, draft.input), output: mergeShape(had.draft.output, draft.output) }; had.count++; if (from) had.from.push(from); }
      else byKey.set(draft.key, { draft, from: from ? [from] : [], count: 1 });
    }
    for (const { draft, from, count } of byKey.values()) {
      const [old] = await ctx.db.find(operations, { applicationId, key: draft.key });
      const caused = from.find((r) => r.cause?.changedPage) ?? from.find((r) => r.cause), shown = from.find((r) => r.shown && r.shown.visible > 0);
      let id: string;
      if (!old) {
        let name = draft.name;
        for (let n = 2; (await ctx.db.find(operations, { applicationId, name })).length; n++) name = `${draft.name}${n}`;
        id = await ctx.db.insert(operations, { applicationId, key: draft.key, name, title: draft.title, effect: draft.effect, ...(draft.entity ? { entity: draft.entity } : {}), mechanism: draft.mechanism, input: draft.input, output: draft.output, stage: "CANDIDATE", confidence: "low", limitations: draft.limitations, observations: count, failures: 0, version: 1, observedAt: now });
        await record(ctx, me, { applicationId, operationId: id, kind: "observed", summary: draft.mechanism.kind === "http" ? `The application made this request on ${page.path}. Its meaning and side effects are inferred from its form.` : `Found on ${page.path}, from the page's own ${draft.mechanism.kind === "table" ? "table headings" : "form and labels"}.` });
      } else {
        id = old.id;
        const why = broken(old, draft);
        if (why) { await demote(ctx, me, old, why); changes.push(`${old.title}: ${why}`); }
        const seen = old.observations + count;
        await ctx.db.patch(operations, id, {
          mechanism: mergeMechanism(old.mechanism, draft.mechanism), input: draft.mechanism.kind === "http" ? mergeInput(old.input as Shape, draft.input) : draft.input, output: draft.mechanism.kind === "http" ? mergeShape(old.output as Shape, draft.output) : draft.output,
          limitations: unique([...old.limitations, ...draft.limitations]), observations: seen, observedAt: now, ...(old.confidence === "low" && seen >= 3 && !why ? { confidence: "medium" as const } : {}),
        });
      }
      // What a person did and what the application then did: noted once, and it counts for more than repetition.
      if (caused?.cause || shown?.shown) {
        const current = (await ctx.db.get(operations, id))!;
        const said = [caused?.cause ? `After a person’s ${caused.cause.action} on “${caused.cause.control}”, the application made this request${caused.cause.changedPage ? " and the page changed" : ""}.` : "", shown?.shown ? `${shown.shown.visible} of ${shown.shown.values} values it returned were visible on the page.` : ""].filter(Boolean).join(" ");
        if (current.confidence === "low" || !old) { await record(ctx, me, { applicationId, operationId: id, kind: "correlated", summary: said }); if (current.confidence === "low") await ctx.db.patch(operations, id, { confidence: "medium" }); }
      }
    }
    const understood = known.stage === "UNDERSTOOD" || (things.size > 0 && byKey.size > 0);
    const navigation = [...(known.navigation as any[]), ...page.navigation].filter((n, i, all) => all.findIndex((x) => x.path === n.path) === i).slice(0, 80);
    await ctx.db.patch(applications, applicationId, { stage: understood ? "UNDERSTOOD" : "DISCOVERED", navigation, observedAt: now });
    return { applicationId, stage: understood ? "UNDERSTOOD" : "DISCOVERED", changes };
  },
});

/** "Username" in a table and "username" in a form are one field. */
function mergeFields(a: Record<string, Shape>, b: Record<string, Shape>): Record<string, Shape> {
  const out = { ...a }, flat = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, ""), names = new Map(Object.keys(a).map((k) => [flat(k), k]));
  for (const [k, v] of Object.entries(b)) { const had = names.get(flat(k)); if (had) out[had] = mergeShape(out[had]!, v); else if (Object.keys(out).length < 120) out[k] = v; }
  return out;
}

export const rename = app.mutation({
  access: "everywhere.publish",
  args: { applicationId: s.string(), name: s.string({ minLength: 1, maxLength: 80 }) },
  handler: async (ctx, a) => { if (!(await ctx.db.get(applications, a.applicationId))) fail("NOT_FOUND", "No such application."); await ctx.db.patch(applications, a.applicationId, { name: a.name.trim() }); return null; },
});
