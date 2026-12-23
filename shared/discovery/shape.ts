import { isSensitiveName } from "./redact.js";
import type { Shape, ShapeType } from "./types.js";

const FORMATS: Array<[string, RegExp]> = [
  ["uuid", /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i],
  ["date-time", /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/],
  ["date", /^\d{4}-\d{2}-\d{2}$/],
  ["email", /^[^\s@]+@[^\s@]+\.[^\s@]+$/],
  ["url", /^https?:\/\/\S+$/],
];

/** The structure of a value. Values are read and dropped. */
export function shapeOf(value: unknown, depth = 0): Shape {
  if (value === null) return { type: "null" };
  if (Array.isArray(value)) {
    if (depth > 6) return { type: "array" };
    const items = value.slice(0, 25).map((v) => shapeOf(v, depth + 1));
    return { type: "array", ...(items.length ? { items: items.reduce(mergeShape) } : {}) };
  }
  switch (typeof value) {
    case "string": {
      const format = FORMATS.find(([, re]) => re.test(value))?.[0];
      return { type: "string", ...(format ? { format } : {}) };
    }
    case "number": return { type: Number.isInteger(value) ? "integer" : "number" };
    case "boolean": return { type: "boolean" };
    case "object": {
      if (depth > 6) return { type: "object" };
      const entries = Object.entries(value as object).filter(([k]) => k.length <= 80 && !["__proto__", "constructor", "prototype"].includes(k)).slice(0, 80);
      const properties = Object.fromEntries(entries.map(([k, v]) => [k, { ...shapeOf(v, depth + 1), ...(isSensitiveName(k) ? { sensitive: true as const } : {}) }]));
      return { type: "object", properties, required: Object.keys(properties).sort() };
    }
    default: return { type: "unknown" };
  }
}

/** Two observations of the same thing: what holds for both. */
export function mergeShape(a: Shape, b: Shape): Shape {
  if (a.type === "null" && b.type === "null") return a;
  if (a.type === "null") return { ...b, nullable: true };
  if (b.type === "null") return { ...a, nullable: true };
  const flags = { ...(a.nullable || b.nullable ? { nullable: true as const } : {}), ...(a.sensitive || b.sensitive ? { sensitive: true as const } : {}) };
  if (a.type !== b.type) {
    const numeric: ShapeType[] = ["integer", "number"];
    return numeric.includes(a.type) && numeric.includes(b.type) ? { type: "number", ...flags } : { type: "unknown", ...flags };
  }
  if (a.type === "object") {
    const properties: Record<string, Shape> = { ...a.properties };
    for (const [k, v] of Object.entries(b.properties ?? {})) properties[k] = properties[k] ? mergeShape(properties[k], v) : v;
    const required = (a.required ?? []).filter((k) => (b.required ?? []).includes(k));
    return { type: "object", properties, required, ...flags };
  }
  if (a.type === "array") {
    const items = a.items && b.items ? mergeShape(a.items, b.items) : a.items ?? b.items;
    return { type: "array", ...(items ? { items } : {}), ...flags };
  }
  return { type: a.type, ...(a.format && a.format === b.format ? { format: a.format } : {}), ...flags };
}

/**
 * How `value` differs from `shape`: a missing required property or another type. New properties are not a problem for a
 * response (an API may add fields); `strict` refuses them, for input a caller supplies.
 */
export function mismatches(value: unknown, shape: Shape, options: { strict?: boolean } = {}, at = ""): string[] {
  const here = at || "the value";
  if (value === null || value === undefined) return shape.nullable || shape.type === "null" || shape.type === "unknown" ? [] : [`${here} is missing`];
  const kind = Array.isArray(value) ? "array" : typeof value === "number" ? (Number.isInteger(value) ? "integer" : "number") : typeof value;
  if (shape.type === "unknown") return [];
  if (kind !== shape.type && !(kind === "integer" && shape.type === "number")) {
    // A field only ever seen empty says nothing about its type.
    return shape.type === "null" ? [] : [`${here} is ${kind}, expected ${shape.type}`];
  }
  if (kind === "array") return (value as unknown[]).slice(0, 25).flatMap((v, i) => (shape.items ? mismatches(v, shape.items, options, `${at}[${i}]`) : [])).slice(0, 10);
  if (kind === "object") {
    const v = value as Record<string, unknown>, out: string[] = [];
    for (const k of shape.required ?? []) if (!(k in v)) out.push(`${at ? `${at}.` : ""}${k} is missing`);
    for (const [k, x] of Object.entries(v)) {
      const known = shape.properties && Object.hasOwn(shape.properties, k) ? shape.properties[k] : undefined;
      if (known) { if (x !== undefined) out.push(...mismatches(x, known, options, at ? `${at}.${k}` : k)); }
      else if (options.strict) out.push(`${at ? `${at}.` : ""}${k} is not an input of this operation`);
    }
    return out.slice(0, 20);
  }
  return [];
}

/** What changed between two shapes, in words: added and removed properties, changed types. */
export function shapeChanges(before: Shape, after: Shape, at = ""): string[] {
  if (before.type !== after.type) return before.type === "null" || after.type === "null" || before.type === "unknown" ? [] : [`${at || "it"} changed from ${before.type} to ${after.type}`];
  if (before.type === "array") return before.items && after.items ? shapeChanges(before.items, after.items, at) : [];
  if (before.type !== "object") return [];
  const a = before.properties ?? {}, b = after.properties ?? {}, name = (k: string) => (at ? `${at}.${k}` : k);
  return [
    ...(before.required ?? []).filter((k) => !(k in b)).map((k) => `${name(k)} was removed`),
    ...Object.keys(b).filter((k) => !(k in a)).map((k) => `${name(k)} was added`),
    ...Object.keys(a).filter((k) => k in b).flatMap((k) => shapeChanges(a[k]!, b[k]!, name(k))),
  ];
}

const TYPES = new Set(["object", "array", "string", "integer", "number", "boolean", "null", "unknown"]);
/** A shape received from a browser, rebuilt from its known parts: nothing else is stored. */
export function cleanShape(x: unknown, depth = 0): Shape {
  const v = x as Partial<Shape> | null;
  if (!v || typeof v !== "object" || !TYPES.has(String(v.type)) || depth > 8) return { type: "unknown" };
  const out: Shape = { type: v.type as ShapeType };
  if (typeof v.format === "string" && FORMATS.some(([f]) => f === v.format)) out.format = v.format;
  if (v.nullable) out.nullable = true;
  if (v.sensitive) out.sensitive = true;
  if (v.type === "object") {
    const entries = Object.entries(v.properties ?? {}).filter(([k]) => /^[\p{L}\p{N}_$@.:\- ]{1,80}$/u.test(k) && !["__proto__", "constructor", "prototype"].includes(k)).slice(0, 80);
    out.properties = Object.fromEntries(entries.map(([k, s]) => [k, { ...cleanShape(s, depth + 1), ...(isSensitiveName(k) ? { sensitive: true as const } : {}) }]));
    out.required = (Array.isArray(v.required) ? v.required : []).filter((k) => typeof k === "string" && Object.hasOwn(out.properties!, k)).sort();
  }
  if (v.type === "array" && v.items) out.items = cleanShape(v.items, depth + 1);
  return out;
}

/** The value at a JSON pointer ("/data/items"), or undefined. */
export function at(value: unknown, pointer: string | undefined): unknown {
  if (!pointer) return value;
  let v = value as any;
  for (const part of pointer.split("/").slice(1)) { if (v === null || typeof v !== "object" || !Object.hasOwn(v, part)) return undefined; v = v[part]; }
  return v;
}
