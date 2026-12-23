import type { QueryParam, ShapeType } from "./types.js";

const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

const isId = (segment: string) =>
  /^\d+$/.test(segment) || /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(segment) || /^[0-9a-f]{12,}$/i.test(segment) ||
  (/^[0-9A-Za-z_-]{12,}$/.test(segment) && /\d.*\d/.test(segment) && /[A-Za-z]/.test(segment) && !segment.includes("-"));

/**
 * Identifiers an application uses that do not look like one ("c1", "apollo"), learned from its own answers: a list at
 * /projects whose records have the id "apollo" makes the second part of /projects/apollo an identifier. In memory only.
 */
export class KnownIds {
  readonly #pairs = new Set<string>();
  readonly #ids = new Set<string>();
  learn(collection: string, id: unknown): void {
    if ((typeof id !== "string" && typeof id !== "number") || String(id).length > 120 || this.#ids.size > 5000) return;
    this.#pairs.add(`${collection}/${id}`);
    if (/\d/.test(String(id))) this.#ids.add(String(id));
  }
  has(before: string | undefined, segment: string): boolean { return this.#pairs.has(`${before}/${segment}`) || this.#ids.has(segment); }
}

/** "projects" → "project", "companies" → "company", "statuses" → "status". */
export function singular(word: string): string {
  if (/(ss|us|is)$/i.test(word)) return word;
  if (/ies$/i.test(word)) return `${word.slice(0, -3)}y`;
  if (/(ses|xes|zes|ches|shes)$/i.test(word)) return word.slice(0, -2);
  return word.replace(/s$/i, "");
}

/**
 * A path with its identifiers named: "/api/projects/42/tasks/7" → "/api/projects/{projectId}/tasks/{id}". The last one is
 * "id"; earlier ones are named for the collection they follow. `values` are the ids found, in order.
 */
export function templateOf(pathname: string, known?: KnownIds): { path: string; params: string[]; values: string[] } {
  const parts = pathname.split("/"), found = parts.map((p, i) => (p && i > 0 && (isId(p) || known?.has(parts[i - 1], decode(p))) ? i : -1)).filter((i) => i >= 0);
  const params: string[] = [], values: string[] = [];
  const last = found.at(-1);
  for (const i of found) {
    values.push(decode(parts[i]!));
    const owner = parts.slice(0, i).reverse().find((p) => p && /^[A-Za-z][\w-]*$/.test(p)) ?? "";
    let name = i === last || !owner ? "id" : `${singular(owner).replace(/[-_](\w)/g, (_, c: string) => c.toUpperCase())}Id`;
    while (params.includes(name)) name += "2";
    params.push(name);
    parts[i] = `{${name}}`;
  }
  return { path: parts.join("/") || "/", params, values };
}

/** The path for these inputs, each encoded; a missing one is refused rather than guessed. */
export function fillPath(template: string, input: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (_, name: string) => {
    const v = input[name];
    if ((typeof v !== "string" && typeof v !== "number") || v === "") throw new Error(`${name} is required`);
    const text = String(v);
    if (text === "." || text === "..") throw new Error(`${name} is not an identifier`);
    return encodeURIComponent(text);
  });
}

const ROLES: Array<[QueryParam["role"], RegExp]> = [
  ["page", /^(page|p|offset|cursor|after|before|start|skip|page\[?(number|offset)\]?|page_?(no|num|number))$/i],
  ["limit", /^(limit|per_?page|page_?size|size|take|count|rows|page\[(size|limit)\])$/i],
  ["search", /^(q|query|search|term|keyword|s|find)$/i],
  ["sort", /^(sort|sort_?by|order|order_?by|ordering|o|dir|direction)$/i],
];

export function describeQuery(search: URLSearchParams | string): QueryParam[] {
  const params = typeof search === "string" ? new URLSearchParams(search) : search, out = new Map<string, QueryParam>();
  for (const [name, value] of params) {
    if (name.length > 60 || out.has(name) || out.size >= 30) continue;
    const type: ShapeType = /^-?\d+$/.test(value) ? "integer" : /^(true|false)$/.test(value) ? "boolean" : "string";
    out.set(name, { name, type, role: ROLES.find(([, re]) => re.test(name))?.[0] ?? "filter" });
  }
  return [...out.values()];
}

/** Paths whose traffic is about signing in or being observed, not about the application's work: never described. */
export const isPrivatePath = (path: string): boolean =>
  /(^|\/)(auth|oauth2?|login|logout|signin|sign-in|signup|sign-up|sessions?|tokens?|refresh|password|2fa|mfa|otp|sso|saml|oidc|csrf|\.well-known)(\/|$)/i.test(path);
