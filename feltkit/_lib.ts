import { fail } from "@feltdb/feltkit";
import type { Shape } from "../shared/discovery/types.js";
import { mismatches } from "../shared/discovery/shape.js";
import { evidence, operations } from "./app.js";

/** The person a call is for, as recorded beside what they did. */
export const who = (ctx: any): { id: string; name: string } => {
  const p = ctx.auth.requirePrincipal();
  return { id: p.id, name: String(p.displayName ?? p.id).slice(0, 120) };
};

export const originOf = (value: string): string => {
  let u: URL;
  try { u = new URL(value); } catch { return fail("INVALID_ARGUMENT", "That is not the address of a web application."); }
  if (!/^https?:$/.test(u.protocol) || u.origin !== value) fail("INVALID_ARGUMENT", "That is not the address of a web application.");
  return u.origin;
};

/** Stored JSON has a size: a page or an API cannot fill the workspace. */
export function bounded<T>(value: T, max: number, what: string): T {
  if (JSON.stringify(value ?? null).length > max) fail("INVALID_ARGUMENT", `${what} is too large.`);
  return value;
}

type Kind = "observed" | "correlated" | "changed" | "validated" | "not-validated" | "executed" | "failed" | "unknown" | "published" | "withdrawn" | "denied";
export const record = (ctx: any, by: { id: string; name: string }, e: { applicationId: string; operationId?: string; runId?: string; kind: Kind; summary: string }) =>
  ctx.db.insert(evidence, { ...e, summary: e.summary.slice(0, 600), by, at: Date.now() });

export function checkInput(op: { input: unknown; title: string }, input: Record<string, unknown>): void {
  const wrong = mismatches(input, op.input as Shape, { strict: true });
  if (wrong.length) fail("INVALID_ARGUMENT", `${op.title}: ${wrong.join("; ")}.`);
  bounded(input, 50_000, "The input");
}

/** Back to CANDIDATE: what we recorded no longer holds, so nobody may rely on it until it is checked again. */
export async function demote(ctx: any, by: { id: string; name: string }, op: any, why: string): Promise<void> {
  if (op.stage !== "VALIDATED" && op.stage !== "AVAILABLE") return;
  await ctx.db.patch(operations, op.id, { stage: "CANDIDATE", confidence: "low", version: op.version + 1 });
  await record(ctx, by, { applicationId: op.applicationId, operationId: op.id, kind: "changed", summary: `No longer relied on: ${why}` });
}

export const unique = <T>(list: T[]): T[] => [...new Set(list)];
