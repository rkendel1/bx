/**
 * From observations to candidates. Deterministic, and deliberately modest: a request seen once is evidence that the
 * application makes it, not that we know what it means or that anyone else may make it. Everything here comes out as a
 * CANDIDATE; only a checked run (feltkit/runs.ts) moves it further.
 */
import { singular } from "./paths.js";
import type { EntityDraft, FormShape, OperationDraft, PageSnapshot, RequestObservation, Shape, TableShape } from "./types.js";
import { isSensitiveName } from "./redact.js";

const label = (w: string) => w.replace(/[-_]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().trim();
const slug = (w: string) => w.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "item";

/** The records inside a response: the value itself, or the first list or object under a wrapper such as "data". */
export function recordsIn(shape: Shape | undefined): { at: string; list: boolean; record: Shape } | null {
  if (!shape) return null;
  if (shape.type === "array") return shape.items?.type === "object" ? { at: "", list: true, record: shape.items } : null;
  if (shape.type !== "object" || !shape.properties) return null;
  const entries = Object.entries(shape.properties);
  const list = entries.find(([k, v]) => v.type === "array" && v.items?.type === "object" && /^(data|items|results|records|rows|list|entries|content|values|nodes)$/i.test(k)) ??
    (entries.filter(([, v]) => v.type === "array").length === 1 ? entries.find(([, v]) => v.type === "array" && v.items?.type === "object") : undefined);
  const looksLikeRecord = Object.keys(shape.properties).some((k) => /^(id|_id|uuid|key)$/i.test(k));
  if (list && !looksLikeRecord) return { at: `/${list[0]}`, list: true, record: list[1].items! };
  const wrapped = entries.find(([k, v]) => /^(data|item|result|record)$/i.test(k) && v.type === "object");
  if (wrapped && !looksLikeRecord) return { at: `/${wrapped[0]}`, list: false, record: wrapped[1] };
  return entries.length ? { at: "", list: false, record: shape } : null;
}

const collectionOf = (path: string) => path.split("/").filter((p) => p && !p.startsWith("{") && !/^(api|v\d+|rest|admin|items|app|change|add|edit|new|view|delete|history)$/i.test(p)).at(-1);

export const entityNameOf = (path: string): string | undefined => {
  const c = collectionOf(path.replace(/\.\w+$/, ""));
  return c ? slug(singular(c)) : undefined;
};

export function entityFromResponse(o: RequestObservation): EntityDraft | null {
  if (o.method !== "GET" || o.status >= 300) return null;
  const found = recordsIn(o.response), name = entityNameOf(o.path);
  if (!found?.record.properties || !name) return null;
  const fields = found.record.properties, identifier = Object.keys(fields).find((k) => /^(id|_id|uuid)$/i.test(k)) ?? Object.keys(fields).find((k) => /^(key|slug|code|number)$/i.test(k));
  // A list tells us a record's shape; a single object without an identifier is a settings blob, not an entity.
  if (!found.list && !identifier) return null;
  const relationships = Object.entries(fields).flatMap(([k, v]) => {
    const m = /^(.+?)(_id|Id|_uuid)$/.exec(k);
    return m && ["integer", "string", "null"].includes(v.type) ? [{ field: k, entity: slug(singular(m[1]!)), basis: "the field's name" }] : [];
  });
  return { name, fields, ...(identifier ? { identifier } : {}), relationships };
}

const VERB: Record<string, string> = { POST: "create", PUT: "replace", PATCH: "update", DELETE: "delete" };

export function operationFromRequest(o: RequestObservation, pageOrigin: string): OperationDraft | null {
  if (o.status < 200 || o.status >= 300 || !/^(GET|POST|PUT|PATCH|DELETE)$/.test(o.method)) return null;
  const read = o.method === "GET", records = recordsIn(o.response);
  if (read && !records) return null;
  const last = o.path.split("/").filter(Boolean).at(-1) ?? "", onRecord = last.startsWith("{");
  const entity = entityNameOf(o.path) ?? "item";
  // POST /orders/{id}/ship: an action on a record, named for its last segment.
  const parts = o.path.split("/").filter(Boolean), action = !read && !onRecord && parts.length >= 2 && parts.at(-2)!.startsWith("{") && o.method === "POST" && singular(last) === last ? slug(last) : null;
  const subject = action ? entityNameOf(parts.slice(0, -1).join("/")) ?? entity : entity;
  const verb = read ? (records?.list ? "list" : "get") : action ?? VERB[o.method]!;
  const properties: Record<string, Shape> = {}, required: string[] = [];
  for (const p of o.pathParams) { properties[p] = { type: "string" }; required.push(p); }
  for (const q of o.query) if (!isSensitiveName(q.name)) properties[q.name] ??= { type: q.type };
  const body = !read && o.request?.type === "object" ? Object.entries(o.request.properties ?? {}) : [];
  for (const [k, v] of body) if (!v.sensitive) { properties[k] ??= v; if (!read && o.method === "POST" && !action && o.request?.required?.includes(k)) required.push(k); }
  const limitations: string[] = [];
  if (o.appAuth === "header") limitations.push("The application signs this request with a credential of its own. It is not read or copied, so this operation cannot run from your browser session; give a deployed app its own credential instead.");
  if (o.origin !== pageOrigin) limitations.push(`It is served by ${o.origin}, not by the page's own site.`);
  if (body.some(([, v]) => v.sensitive)) limitations.push("It carries sensitive fields, which are never recorded: they cannot be supplied here.");
  if (!read && o.request && o.request.type !== "object") limitations.push("Its request is not a JSON object.");
  return {
    key: `${o.method} ${o.origin === pageOrigin ? "" : o.origin}${o.path}`,
    name: `${subject}.${verb}`, title: `${verb[0]!.toUpperCase()}${verb.slice(1)} ${label(verb === "list" ? collectionOf(o.path) ?? entity : subject)}`,
    effect: read ? "read" : "write", entity: subject,
    mechanism: { kind: "http", origin: o.origin, method: o.method, path: o.path, pathParams: o.pathParams, query: read ? o.query.filter((q) => !isSensitiveName(q.name)).map((q) => q.name) : [], body: body.filter(([, v]) => !v.sensitive).map(([k]) => k), ...(records?.at ? { itemsAt: records.at } : {}) },
    input: { type: "object", properties, required: [...new Set(required)].sort() },
    output: o.response ?? { type: "unknown" },
    limitations,
  };
}

/** A table on a page is a read of its rows, whatever the application calls behind it. */
export function operationFromTable(page: PageSnapshot, table: TableShape, params: string[]): OperationDraft | null {
  const columns = table.columns.filter(Boolean);
  if (columns.length < 2) return null;
  const entity = (table.rowPath && entityNameOf(table.rowPath)) ?? entityNameOf(page.path) ?? slug(singular(table.title || page.heading));
  const search = page.forms.filter((f) => f.method === "GET").flatMap((f) => f.fields).filter((f) => f.type !== "hidden" && !f.sensitive).map((f) => f.name);
  const query = [...new Set(search)].slice(0, 10);
  const row: Record<string, Shape> = Object.fromEntries(columns.map((c) => [c, { type: "string" } as Shape]));
  if (table.rowPath) row["id"] = { type: "string" };
  return {
    key: `TABLE ${page.path}#${table.key}`, name: `${entity}.rows`, title: `Read the ${label(collectionOf(table.rowPath ?? page.path) ?? (table.title || page.heading || entity))} table`, effect: "read", entity,
    mechanism: { kind: "table", path: page.path, pathParams: params, table: table.key, columns, query },
    input: { type: "object", properties: { ...Object.fromEntries(params.map((p) => [p, { type: "string" } as Shape])), ...Object.fromEntries(query.map((q) => [q, { type: "string" } as Shape])) }, required: params },
    output: { type: "array", items: { type: "object", properties: row, required: columns } },
    limitations: ["It reads the page a person sees: only the rows on that page, as text."],
  };
}

const FIELD_TYPE: Record<string, Shape> = { number: { type: "number" }, boolean: { type: "boolean" } };

/** A form that posts is a write. Its hidden fields (tokens, state) stay the page's own business. */
export function operationFromForm(page: PageSnapshot, form: FormShape, params: string[]): OperationDraft | null {
  if (form.method !== "POST" || isAccountForm(form)) return null;
  const fields = form.fields.filter((f) => !f.sensitive && !["hidden", "file", "password", "multi"].includes(f.type));
  if (!fields.length) return null;
  const entity = entityNameOf(page.path) ?? slug(singular(form.title)), changes = params.length > 0, submit = form.submits[0] ?? "";
  const verb = changes ? "edit" : "add";
  const skipped = form.fields.filter((f) => f.type === "file" || f.type === "multi" || f.type === "password" || (f.sensitive && f.type !== "hidden"));
  return {
    key: `FORM ${page.path}#${form.key}`, name: `${entity}.${verb}`, title: `${changes ? "Edit" : "Add"} ${label(entity)}`, effect: "write", entity,
    mechanism: { kind: "form", path: page.path, pathParams: params, form: form.key, fields: fields.map((f) => f.name), submit },
    input: {
      type: "object",
      properties: { ...Object.fromEntries(params.map((p) => [p, { type: "string" } as Shape])), ...Object.fromEntries(fields.map((f) => [f.name, FIELD_TYPE[f.type] ?? { type: "string", ...(f.options ? { options: f.options } : {}) }])) },
      required: [...params, ...(changes ? [] : fields.filter((f) => f.required).map((f) => f.name))].sort(),
    },
    output: { type: "object", properties: { location: { type: "string" }, message: { type: "string", nullable: true } }, required: ["location"] },
    limitations: ["It fills in and submits the application's own form in a tab of your browser.", ...(skipped.length ? [`It leaves these fields as they are: ${skipped.map((f) => f.label || f.name).join(", ")}.`] : [])],
  };
}

/** Sign-in, sign-out and password forms are the person's own business: never an operation. */
export const isAccountForm = (form: Pick<FormShape, "action" | "fields">): boolean =>
  /(^|\/)(login|logout|signin|signout|sign-in|sign-out|password|password_change|register|signup)(\/|$)/i.test(form.action) ||
  (form.fields.some((f) => f.type === "password") && form.fields.filter((f) => f.type !== "hidden").length <= 3);

export const pathParams = (template: string): string[] => [...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!);

/** Everything one batch of observations suggests. */
export function drafts(page: PageSnapshot, requests: RequestObservation[]): { operations: Array<{ draft: OperationDraft; from: RequestObservation | null }>; entities: EntityDraft[] } {
  const operations: Array<{ draft: OperationDraft; from: RequestObservation | null }> = [], entities: EntityDraft[] = [], params = pathParams(page.path);
  for (const r of requests) {
    const e = entityFromResponse(r), o = operationFromRequest(r, page.origin);
    if (e) entities.push(e);
    if (o) operations.push({ draft: o, from: r });
  }
  for (const t of page.tables) {
    const o = operationFromTable(page, t, params);
    if (!o) continue;
    operations.push({ draft: o, from: null });
    const row = (o.output.items as Shape).properties!;
    if (o.entity) entities.push({ name: o.entity, fields: row, ...(row["id"] ? { identifier: "id" } : {}), relationships: [] });
  }
  for (const f of page.forms) {
    const o = operationFromForm(page, f, params);
    if (!o) continue;
    operations.push({ draft: o, from: null });
    if (o.entity) entities.push({ name: o.entity, fields: Object.fromEntries((o.mechanism as { fields: string[] }).fields.map((n) => [n, o.input.properties![n]!])), relationships: [] });
  }
  return { operations, entities };
}
