/**
 * Interface discovery and form handling, on a real Document: what a page offers, by its accessible structure (labels,
 * roles, headings), never by position on screen. Reading structure returns no values; readTable and readForm return the
 * values a person asked for, with sensitive ones removed.
 */
import { clip, isSensitiveName, looksSecret, REDACTED } from "./redact.js";
import { KnownIds, templateOf } from "./paths.js";
import type { FieldShape, FormShape, PageSnapshot, TableShape } from "./types.js";

/** What this page has shown to be identifiers (shared with the request observer). */
export const known = new KnownIds();

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const q = <T extends Element = HTMLElement>(root: ParentNode, sel: string) => [...root.querySelectorAll<T>(sel)];
const text = (el: Element | null | undefined, max?: number) => clip((el as HTMLElement | null)?.innerText ?? el?.textContent ?? "", max);

export function isVisible(el: Element): boolean {
  if (el.closest("[hidden],[aria-hidden=true]")) return false;
  const e = el as HTMLElement & { checkVisibility?: (o: object) => boolean };
  return e.checkVisibility ? e.checkVisibility({ visibilityProperty: true }) : e.getClientRects().length > 0;
}

/** The name assistive technology would give it: the subset of the accessible-name computation that pages use. */
export function accessibleName(el: Element): string {
  const by = el.getAttribute("aria-labelledby");
  if (by) { const named = by.split(/\s+/).map((id) => text(el.ownerDocument.getElementById(id))).filter(Boolean).join(" "); if (named) return clip(named); }
  const aria = el.getAttribute("aria-label");
  if (aria?.trim()) return clip(aria);
  const labels = (el as HTMLInputElement).labels;
  if (labels?.length) { const l = [...labels].map((x) => text(x)).filter(Boolean).join(" "); if (l) return clip(l.replace(/\s*[*:]\s*$/, "")); }
  if (el instanceof HTMLInputElement && /^(submit|button|reset)$/.test(el.type)) return clip(el.value || el.type);
  return text(el) || clip(el.getAttribute("title") ?? el.getAttribute("placeholder") ?? el.querySelector("img[alt]")?.getAttribute("alt") ?? "");
}

const pathOf = (href: string, doc: Document): string | null => {
  try { const u = new URL(href, doc.baseURI); return u.origin === doc.location.origin ? u.pathname : null; } catch { return null; }
};

function fieldOf(el: Field): FieldShape | null {
  if (!el.name || el.disabled || el.type === "hidden") return null; // Hidden fields are the form's own business: not even their names are kept.
  const type = el instanceof HTMLSelectElement ? (el.multiple ? "multi" : "choice") : el instanceof HTMLTextAreaElement ? "longtext"
    : ({ checkbox: "boolean", radio: "choice", number: "number", range: "number", date: "date", "datetime-local": "date", email: "email", url: "url", file: "file", hidden: "hidden", password: "password" } as Record<string, string>)[el.type] ?? "text";
  if (el instanceof HTMLInputElement && /^(submit|button|reset|image)$/.test(el.type)) return null;
  const label = accessibleName(el), sensitive = type === "password" || isSensitiveName(el.name) || /^(current|new)-password|one-time-code|cc-/.test(el.autocomplete);
  const options = el instanceof HTMLSelectElement && !sensitive ? [...el.options].filter((o) => o.value !== "").slice(0, 50).map((o) => clip(o.text, 80)) : undefined;
  // A field the form already fills in need not be given.
  const filled = el instanceof HTMLSelectElement ? [...el.options].some((o) => o.defaultSelected && o.value !== "") || Boolean(el.options[0]?.value) : el.type === "radio" || el.type === "checkbox" ? false : el.defaultValue !== "";
  return { name: clip(el.name, 80), label, type, required: (el.required || el.getAttribute("aria-required") === "true") && !filled, ...(options?.length ? { options } : {}), ...(sensitive ? { sensitive: true } : {}) };
}

const TABLES = "table,[role=table],[role=grid],[role=treegrid]";
const keyOf = (el: Element, index: number, fallback: string) => clip(el.id && !/\d{4,}/.test(el.id) ? el.id : el.getAttribute("name") || el.getAttribute("aria-label")?.toLowerCase().replace(/\W+/g, "-") || `${fallback}-${index + 1}`, 60);

const forms = (doc: Document) => q<HTMLFormElement>(doc, "form").filter((f) => !f.querySelector(TABLES) || !q(f, `${TABLES} tbody tr`).length);
const submitsOf = (form: HTMLFormElement) => q<HTMLElement>(form, "button,input[type=submit],input[type=image]").filter((b) => (b as HTMLButtonElement).type === "submit" && !(b as HTMLButtonElement).disabled);
/** The plain "save this" button first: not one that also starts another, continues or deletes. */
const rank = (name: string) => (/delete|remove|cancel|reset/i.test(name) ? 9 : / and |another|continue|draft|preview/i.test(name) ? 5 : /^(save|create|submit|update|add|apply|search|ok)\b/i.test(name) ? 0 : 2);

const headingFor = (el: Element) => text(el.querySelector("caption,legend,h1,h2,h3")) || text(el.closest("section,article,fieldset,[role=region],main")?.querySelector("h1,h2,h3"));

function formShape(form: HTMLFormElement, index: number, doc: Document): FormShape {
  const seen = new Set<string>(), fields = [...form.elements].flatMap((e) => (e instanceof HTMLInputElement || e instanceof HTMLSelectElement || e instanceof HTMLTextAreaElement ? [fieldOf(e)] : []))
    .filter((f): f is FieldShape => f !== null && !seen.has(f.name) && Boolean(seen.add(f.name))).slice(0, 80);
  return {
    key: keyOf(form, index, "form"), title: clip(form.getAttribute("aria-label") || headingFor(form)), method: form.method.toUpperCase() === "POST" ? "POST" : form.hasAttribute("method") || form.hasAttribute("action") ? "GET" : "NONE",
    action: templateOf(pathOf(form.getAttribute("action") || doc.location.href, doc) ?? "/", known).path, fields,
    submits: [...new Set(submitsOf(form).map(accessibleName).filter(Boolean))].sort((a, b) => rank(a) - rank(b)).slice(0, 6),
  };
}

/** The tables a page is about: not the ones its navigation is laid out with, which every page repeats. */
const tablesOf = (doc: Document) => q(doc, TABLES).filter((t) => isVisible(t) && !t.closest("nav,aside,[role=navigation]"));
const rowsOf = (table: Element) => q(table, "tr,[role=row]").filter((r) => r.closest(TABLES) === table);
const cellsOf = (row: Element) => [...row.querySelectorAll("th,td,[role=columnheader],[role=rowheader],[role=gridcell],[role=cell]")].filter((c) => c.closest("tr,[role=row]") === row);

/** The header cells' names by position, and the data rows. Null for a table used for layout. */
function gridOf(table: Element): { columns: string[]; rows: Element[] } | null {
  const rows = rowsOf(table), head = rows.find((r) => cellsOf(r).length > 1 && cellsOf(r).every((c) => c.matches("th,[role=columnheader]") || (c.tagName === "TD" && !text(c))));
  if (!head) return null;
  // The label alone: a sortable header often carries its own controls and hints.
  const names = cellsOf(head).map((c) => clip(c.getAttribute("aria-label") || text(c.querySelector(".text a, a, button, span")) || text(c), 60)), seen = new Map<string, number>();
  const columns = names.map((n) => { if (!n) return ""; const k = seen.get(n) ?? 0; seen.set(n, k + 1); return k ? `${n} ${k + 1}` : n; });
  return { columns, rows: rows.slice(rows.indexOf(head) + 1).filter((r) => cellsOf(r).length && !cellsOf(r).every((c) => c.matches("[role=columnheader],thead th"))) };
}

function rowLink(row: Element, doc: Document): { path: string; id: string } | null {
  for (const a of q<HTMLAnchorElement>(row, "a[href]")) {
    const p = pathOf(a.getAttribute("href")!, doc);
    if (!p) continue;
    const t = templateOf(p, known);
    if (t.values.length) return { path: t.path, id: t.values.at(-1)! };
  }
  return null;
}

/** Rows that link to paths alike but for one part: that part identifies the row. */
function learnFromLinks(rows: Element[], doc: Document): void {
  const paths = rows.slice(0, 100).flatMap((r) => { const a = r.querySelector("a[href]"), p = a && pathOf(a.getAttribute("href")!, doc); return p ? [p.split("/")] : []; });
  if (paths.length < 2 || paths.some((p) => p.length !== paths[0]!.length)) return;
  const differ = paths[0]!.map((_, i) => i).filter((i) => new Set(paths.map((p) => p[i])).size > 1), i = differ[0];
  if (differ.length !== 1 || !i || new Set(paths.map((p) => p[i])).size !== paths.length) return;
  for (const p of paths) known.learn(p[i - 1]!, decodeURIComponent(p[i]!));
}

function tableShape(table: Element, index: number, doc: Document): TableShape | null {
  const grid = gridOf(table);
  if (!grid || grid.columns.filter(Boolean).length < 2) return null;
  learnFromLinks(grid.rows, doc);
  const links = new Set(grid.rows.slice(0, 25).map((r) => rowLink(r, doc)?.path).filter(Boolean));
  return { key: keyOf(table, index, "table"), title: clip(table.getAttribute("aria-label") || headingFor(table)), columns: grid.columns.filter(Boolean).slice(0, 40), rows: grid.rows.length, ...(links.size === 1 ? { rowPath: [...links][0]! } : {}) };
}

export function snapshot(doc: Document): PageSnapshot {
  const main = doc.querySelector("main,[role=main],#content") ?? doc.body, { path, params } = templateOf(doc.location.pathname, known);
  const formList = forms(doc).map((f, i) => formShape(f, i, doc)).filter((f) => f.fields.length).slice(0, 20);
  const tables = tablesOf(doc).map((t, i) => tableShape(t, i, doc)).filter((t): t is TableShape => t !== null).slice(0, 10);
  const navigation = new Map<string, string>();
  for (const a of q<HTMLAnchorElement>(doc, "nav a[href],[role=navigation] a[href],header a[href],aside a[href]")) {
    const p = pathOf(a.getAttribute("href")!, doc), name = accessibleName(a);
    // A link to one record (a "recent" list) is named after it: data, not structure.
    if (p && name && navigation.size < 60 && !templateOf(p, known).values.length && !navigation.has(templateOf(p, known).path)) navigation.set(templateOf(p, known).path, name);
  }
  const controls = q(main, "button,[role=button],[role=tab],[role=menuitem],[role=switch]").filter((b) => !b.closest("form") && isVisible(b)).slice(0, 60)
    .map((b) => ({ name: accessibleName(b), role: b.getAttribute("role") ?? "button" })).filter((c, i, all) => c.name && all.findIndex((x) => x.name === c.name) === i);
  const posts = formList.some((f) => f.method === "POST" && f.fields.some((x) => x.type !== "hidden"));
  return {
    origin: doc.location.origin, path, title: clip(doc.title), heading: text(main.querySelector("h1,[role=heading]") ?? doc.querySelector("h1")),
    kind: tables.length ? "list" : posts ? "form" : params.length ? "detail" : "other",
    landmarks: [...new Set(q(doc, "main,nav,header,footer,aside,[role=main],[role=navigation],[role=banner],[role=search],[role=complementary],[role=contentinfo]").map((e) => e.getAttribute("role") ?? e.tagName.toLowerCase()))],
    navigation: [...navigation].map(([p, label]) => ({ label, path: p })), forms: formList, tables, controls,
  };
}

/** The rows a person sees in one table, as text by column. */
export function readTable(doc: Document, key: string, limit = 200): Array<Record<string, string>> | null {
  const table = tablesOf(doc).find((t, i) => keyOf(t, i, "table") === key), grid = table && gridOf(table);
  if (!grid) return null;
  return grid.rows.slice(0, limit).map((r) => {
    const cells = cellsOf(r), id = rowLink(r, doc)?.id;
    const row: Record<string, string> = {};
    grid.columns.forEach((c, i) => {
      if (!c) return;
      // An icon says yes or no with its alternative text.
      const v = text(cells[i], 500) || clip(cells[i]?.querySelector("img[alt],[aria-label]")?.getAttribute("alt") ?? cells[i]?.querySelector("[aria-label]")?.getAttribute("aria-label") ?? "");
      row[c] = isSensitiveName(c) || looksSecret(v) ? REDACTED : v;
    });
    return id !== undefined ? { ...row, id } : row;
  });
}

const formBy = (doc: Document, key: string) => forms(doc).find((f, i) => keyOf(f, i, "form") === key) ?? null;
const named = (form: HTMLFormElement, name: string) => [...form.elements].filter((e): e is Field => (e as Field).name === name && !(e as Field).disabled);

/** The current values of these fields, as the form would submit them. */
export function readForm(doc: Document, key: string, fields: string[]): Record<string, unknown> | null {
  const form = formBy(doc, key);
  if (!form) return null;
  return Object.fromEntries(fields.flatMap((name): Array<[string, unknown]> => {
    const [el] = named(form, name);
    if (!el || isSensitiveName(name)) return [];
    if (el instanceof HTMLInputElement && el.type === "checkbox") return [[name, el.checked]];
    if (el instanceof HTMLInputElement && el.type === "radio") return [[name, (named(form, name) as HTMLInputElement[]).find((r) => r.checked)?.value ?? ""]];
    return [[name, el instanceof HTMLSelectElement ? clip(el.selectedOptions[0]?.text ?? "", 200) : el.value]];
  }));
}

/** Fills fields as typing would (frameworks see the change). Returns what could not be filled; nothing is submitted. */
export function fillForm(doc: Document, key: string, values: Record<string, unknown>): string[] {
  const form = formBy(doc, key), problems: string[] = [];
  if (!form) return ["The form is no longer on this page."];
  const set = (el: Field, property: "value" | "checked", v: string | boolean) => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), property)!.set!.call(el, v);
    for (const type of ["input", "change"]) el.dispatchEvent(new Event(type, { bubbles: true }));
  };
  for (const [name, value] of Object.entries(values)) {
    const [el] = named(form, name), v = String(value ?? "");
    if (!el || isSensitiveName(name)) { problems.push(`${name} is not a field of this form.`); continue; }
    if (el instanceof HTMLInputElement && ["password", "file", "hidden"].includes(el.type)) { problems.push(`${name} is filled in by a person only.`); continue; }
    if (el instanceof HTMLInputElement && el.type === "checkbox") { if (el.checked !== (value === true || v === "true")) el.click(); continue; }
    if (el instanceof HTMLInputElement && el.type === "radio") {
      const choice = (named(form, name) as HTMLInputElement[]).find((r) => r.value === v || accessibleName(r) === v);
      if (choice) choice.click(); else problems.push(`${name} has no choice “${clip(v, 40)}”.`);
      continue;
    }
    if (el instanceof HTMLSelectElement) {
      const choice = [...el.options].find((o) => clip(o.text, 200) === v || o.value === v);
      if (choice) set(el, "value", choice.value); else problems.push(`${name} has no choice “${clip(v, 40)}”.`);
      continue;
    }
    set(el, "value", v);
  }
  return problems;
}

/** Presses the form's own button. Returns false when it is gone, or when the browser's own validation would refuse. */
export function submitForm(doc: Document, key: string, submit: string): { ok: true } | { ok: false; problems: string[] } {
  const form = formBy(doc, key);
  if (!form) return { ok: false, problems: ["The form is no longer on this page."] };
  const invalid = form.noValidate ? [] : ([...form.elements] as Field[]).filter((e) => e.willValidate && !e.validity.valid).map((e) => `${accessibleName(e) || e.name}: ${e.validationMessage}`);
  if (invalid.length) return { ok: false, problems: invalid.map((p) => clip(p, 200)) };
  const button = submitsOf(form).find((b) => accessibleName(b) === submit) ?? (submit ? null : submitsOf(form)[0]);
  if (!button) return { ok: false, problems: [`Its “${clip(submit, 40)}” button is gone.`] };
  // After this answer has left: submitting may unload the page.
  setTimeout(() => button.click(), 30);
  return { ok: true };
}

/** What the page says after a submission: the errors it shows, and the confirmation it shows. */
export function outcomeOf(doc: Document, key: string): { location: string; errors: string[]; message: string | null; formStillThere: boolean } {
  const all = (sel: string) => [...new Set(q(doc, sel).filter(isVisible).map((e) => text(e, 300)).filter(Boolean))].slice(0, 8);
  const errors = all(".errornote,.errorlist,[aria-invalid=true] ~ .error,.field-error,.invalid-feedback,[role=alert]");
  const invalid = q(doc, "[aria-invalid=true]").filter(isVisible).map((e) => `${accessibleName(e)} was not accepted`);
  const messages = all(".messagelist li,[role=status],.alert-success,.flash,.notice,.toast");
  return { location: templateOf(doc.location.pathname, known).path, errors: errors.length ? errors : invalid, message: messages[0] ?? null, formStillThere: formBy(doc, key) !== null };
}

/** The words on the page (its main part), for a question about it: no field values, nothing sensitive, bounded. */
export function readText(doc: Document, max = 6000): string {
  const main = (doc.querySelector("main,[role=main],#content") ?? doc.body) as HTMLElement;
  const lines = main.innerText.split("\n").map((l) => clip(l, 400)).filter(Boolean).map((l) => (l.split(" ").some(looksSecret) ? REDACTED : l));
  const joined = lines.join("\n");
  return joined.length > max ? `${joined.slice(0, max)}…` : joined;
}
