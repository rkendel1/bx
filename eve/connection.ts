/** Everywhere's side of the two Org EVE contracts it speaks: `eve-capabilities/1` and `appport/1`. No SDK, no state. */
import { createHash, randomUUID } from "node:crypto";

/** The one credential: what an Org EVE administrator hands over on Connect, and the workspace it is for. */
export interface Connection { url: string; token: string; grant: string; workspace: string }

export function parseConnection(raw: string | null): Connection | null {
  if (!raw) return null;
  const c = JSON.parse(raw) as Connection;
  const u = new URL(c.url), local = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  if (u.protocol !== "https:" && !(local && u.protocol === "http:")) throw new Error("the Org EVE address must be https");
  for (const k of ["token", "grant", "workspace"] as const) if (typeof c[k] !== "string" || !c[k]) throw new Error(`the Org EVE connection has no ${k}`);
  return { url: u.origin, token: c.token, grant: c.grant, workspace: c.workspace };
}

export class EveError extends Error { constructor(readonly code: string, message: string) { super(message); } }

export async function call<T>(c: Connection, name: string, input: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${c.url}/appport`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000), headers: { "content-type": "application/json", authorization: `Bearer ${c.token}` },
      body: JSON.stringify({ protocol: "appport/1", type: "request", requestId: randomUUID(), capability: { name, version: 1 }, invocation: { grantRef: c.grant }, input }),
    });
  } catch { throw new EveError("UNREACHABLE", "Org EVE did not answer."); }
  const body = (await res.json().catch(() => null)) as { ok?: boolean; output?: T; error?: { code: string; message: string } } | null;
  if (!body?.ok) throw new EveError(body?.error?.code ?? `HTTP_${res.status}`, body?.error?.message ?? `Org EVE answered ${res.status}.`);
  return body.output as T;
}

const canonical = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map((x) => canonical(x === undefined ? null : x)).join(",")}]`
    : v && typeof v === "object" ? `{${Object.keys(v).filter((k) => (v as Record<string, unknown>)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`
      : JSON.stringify(v);
export const digest = (input: unknown): string => `sha256:${createHash("sha256").update(canonical(input)).digest("hex")}`;
