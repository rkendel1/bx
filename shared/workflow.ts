/**
 * Workflows: named steps over verified operations, across one application or several. Data moves by reference, records
 * are matched by an identifier someone chose, and nothing here calls a model. The same code runs in the workspace (where a
 * person's browser performs each step) and in an application generated from it (where a server does).
 */
import { at } from "./discovery/shape.js";

/** A value from the workflow's input, an earlier step's output, or the item being repeated over. */
export interface Ref { from: string; at?: string }
export type Value = Ref | string | number | boolean | null;

export type Step =
  | { id: string; kind: "operation"; operation: string; input: Record<string, Value>; each?: Ref }
  | { id: string; kind: "match"; left: Ref; right: Ref; on: [string, string]; compare: Array<[string, string]> };

export interface Definition { inputs: string[]; steps: Step[] }

export const MAX_EACH = 25;
const isRef = (v: unknown): v is Ref => typeof v === "object" && v !== null && typeof (v as Ref).from === "string";

/** What is wrong with a definition, in words. Empty: it can run. */
export function problems(d: Definition, operations: ReadonlySet<string>): string[] {
  const out: string[] = [], known = new Set(["$input"]);
  if (!Array.isArray(d?.steps) || !d.steps.length || d.steps.length > 20) return ["A workflow has 1 to 20 steps."];
  const check = (v: unknown, where: string, item: boolean) => { if (isRef(v) && !known.has(v.from) && !(item && v.from === "$item")) out.push(`${where} refers to “${v.from}”, which is not an earlier step.`); };
  for (const s of d.steps) {
    if (!/^[a-z][a-z0-9]{0,30}$/.test(s?.id ?? "") || known.has(s.id)) { out.push(`Each step needs its own short name (“${s?.id}”).`); continue; }
    if (s.kind === "operation") {
      if (!operations.has(s.operation)) out.push(`Step ${s.id} uses an operation that is not available.`);
      if (s.each) check(s.each, `Step ${s.id}`, false);
      for (const v of Object.values(s.input ?? {})) check(v, `Step ${s.id}`, Boolean(s.each));
    } else if (s.kind === "match") {
      check(s.left, `Step ${s.id}`, false); check(s.right, `Step ${s.id}`, false);
      if (!Array.isArray(s.on) || s.on.length !== 2 || !s.on.every((f) => typeof f === "string" && f)) out.push(`Step ${s.id} must say which field identifies a record on each side.`);
    } else out.push(`Step ${(s as Step).id} is of no known kind.`);
    known.add(s.id);
  }
  return out;
}

export interface Scope { $input: Record<string, unknown>; [step: string]: unknown }

export function resolve(value: Value, scope: Scope, item?: unknown): unknown {
  if (!isRef(value)) return value;
  const root = value.from === "$item" ? item : scope[value.from];
  return at(root, value.at);
}

/** The inputs of an operation step: one, or one per item. */
export function inputsOf(step: Extract<Step, { kind: "operation" }>, scope: Scope): Array<Record<string, unknown>> {
  const make = (item?: unknown) => Object.fromEntries(Object.entries(step.input).map(([k, v]) => [k, resolve(v, scope, item)] as const).filter(([, v]) => v !== undefined));
  if (!step.each) return [make()];
  const items = resolve(step.each, scope);
  if (!Array.isArray(items)) throw new Error(`Step ${step.id} repeats over something that is not a list.`);
  if (items.length > MAX_EACH) throw new Error(`Step ${step.id} would run ${items.length} times; at most ${MAX_EACH} at once.`);
  return items.map(make);
}

/** Two values as the same fact: "1,200.00" and 1200, "ACME " and "acme". */
export function same(a: unknown, b: unknown): boolean {
  const norm = (v: unknown) => {
    const t = String(v ?? "").trim(), n = t.replace(/^[^\d.-]{0,3}(?=[\d.-])/, "").replace(/,(?=\d{3}\b)/g, "");
    return /^-?\d+(\.\d+)?$/.test(n) && !/^0\d/.test(n) ? String(Number(n)) : t.toLowerCase();
  };
  return norm(a) === norm(b);
}

export interface MatchResult {
  matched: number;
  /** Records on both sides that disagree on a compared field. */
  differences: Array<{ key: string; left: unknown; right: unknown; fields: Array<{ left: string; right: string; leftValue: unknown; rightValue: unknown }> }>;
  onlyLeft: unknown[];
  onlyRight: unknown[];
  /** Keys more than one record carries: never guessed between. */
  ambiguous: string[];
}

export function match(step: Extract<Step, { kind: "match" }>, scope: Scope): MatchResult {
  const side = (ref: Ref, field: string) => {
    const list = resolve(ref, scope);
    if (!Array.isArray(list)) throw new Error(`Step ${step.id} compares something that is not a list.`);
    const by = new Map<string, unknown[]>();
    for (const r of list) { const k = String((r as Record<string, unknown>)?.[field] ?? "").trim().toLowerCase(); by.set(k, [...(by.get(k) ?? []), r]); }
    return by;
  };
  const left = side(step.left, step.on[0]), right = side(step.right, step.on[1]);
  const out: MatchResult = { matched: 0, differences: [], onlyLeft: [], onlyRight: [], ambiguous: [] };
  for (const [key, ls] of left) {
    const rs = right.get(key) ?? [];
    if (!key || !rs.length) { out.onlyLeft.push(...ls); continue; }
    if (ls.length > 1 || rs.length > 1) { out.ambiguous.push(key); continue; }
    const l = ls[0] as Record<string, unknown>, r = rs[0] as Record<string, unknown>;
    const fields = step.compare.filter(([a, b]) => !same(l[a], r[b])).map(([a, b]) => ({ left: a, right: b, leftValue: l[a] ?? null, rightValue: r[b] ?? null }));
    if (fields.length) out.differences.push({ key, left: l, right: r, fields }); else out.matched++;
  }
  for (const [key, rs] of right) if (!key || !left.has(key)) out.onlyRight.push(...rs);
  return out;
}
