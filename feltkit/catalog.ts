/** What the workspace knows, and the one decision that makes an operation usable: a person publishing it. */
import { fail, s } from "@feltdb/feltkit";
import { app, applications, entities, evidence, operations, pages, runs } from "./app.js";
import { entityNameOf } from "../shared/discovery/infer.js";
import { record, who } from "./_lib.js";

export const list = app.query({
  access: "everywhere.read",
  handler: async (ctx) => {
    const all = await ctx.db.find(applications, {}, { orderBy: [{ field: "name", direction: "asc" }] }), ops = await ctx.db.find(operations, {});
    return all.map((a) => { const mine = ops.filter((o) => o.applicationId === a.id); return { id: a.id, origin: a.origin, name: a.name, stage: a.stage, observedAt: a.observedAt, operations: mine.length, available: mine.filter((o) => o.stage === "AVAILABLE").length }; });
  },
});

export const byOrigin = app.query({
  access: "everywhere.read",
  args: { origin: s.string() },
  handler: async (ctx, { origin }) => (await ctx.db.find(applications, { origin }))[0]?.id ?? null,
});

export const application = app.query({
  access: "everywhere.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const a = await ctx.db.get(applications, id);
    if (!a) return null;
    const [ps, es, ops, ev] = [await ctx.db.find(pages, { applicationId: id }), await ctx.db.find(entities, { applicationId: id }), await ctx.db.find(operations, { applicationId: id }), await ctx.db.find(evidence, { applicationId: id }, { orderBy: [{ field: "at", direction: "desc" }], limit: 60 })];
    // Applications make many requests of their own (settings, tracking). What a person works with is what their pages are about.
    const about = new Set([...ps.map((p) => entityNameOf(p.path)), ...ops.filter((o) => (o.mechanism as { kind: string }).kind !== "http").map((o) => o.entity)]);
    const background = (o: { entity?: string; stage: string }) => o.stage === "CANDIDATE" && ops.some((x) => about.has(x.entity)) && !about.has(o.entity);
    return { ...a, pages: ps, entities: es.sort((x, y) => (x.name < y.name ? -1 : 1)), operations: ops.sort((x, y) => (x.name < y.name ? -1 : 1)).map((o) => ({ ...o, background: background(o) })), evidence: ev };
  },
});

/** One operation with everything that supports it. */
export const operation = app.query({
  access: "everywhere.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const o = await ctx.db.get(operations, id);
    if (!o) return null;
    return { ...o, evidence: await ctx.db.find(evidence, { operationId: id }, { orderBy: [{ field: "at", direction: "desc" }], limit: 50 }) };
  },
});

export const publish = app.mutation({
  access: "everywhere.publish",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const o = await ctx.db.get(operations, id), me = who(ctx);
    if (!o) fail("NOT_FOUND", "No such operation.");
    if (o.stage === "CANDIDATE") fail("FAILED_PRECONDITION", "It has not been checked yet. Check it first: seeing an operation is not knowing that it works.");
    if (o.stage === "AVAILABLE") return null;
    if (o.stage === "DEPRECATED" && !o.validatedAt) fail("FAILED_PRECONDITION", "It was withdrawn before it was ever checked.");
    await ctx.db.patch(operations, id, { stage: "AVAILABLE", publishedBy: me });
    await record(ctx, me, { applicationId: o.applicationId, operationId: id, kind: "published", summary: o.effect === "write" ? "Available to the workspace. Each use still needs the person’s approval." : "Available to the workspace." });
    return null;
  },
});

export const withdraw = app.mutation({
  access: "everywhere.publish",
  args: { id: s.string() },
  handler: async (ctx, { id }) => {
    const o = await ctx.db.get(operations, id), me = who(ctx);
    if (!o) fail("NOT_FOUND", "No such operation.");
    await ctx.db.patch(operations, id, { stage: "DEPRECATED" });
    await record(ctx, me, { applicationId: o.applicationId, operationId: id, kind: "withdrawn", summary: "Withdrawn: nobody can use it, and Org EVE no longer sees it." });
    return null;
  },
});

/** Forgets an application: everything learned about it, and every run's result. */
export const forget = app.mutation({
  access: "everywhere.publish",
  args: { id: s.string(), confirm: s.string() },
  handler: async (ctx, { id, confirm }) => {
    const a = await ctx.db.get(applications, id);
    if (!a) fail("NOT_FOUND", "No such application.");
    if (confirm !== a.name) fail("INVALID_ARGUMENT", "Type the application’s name to forget it.");
    for (const c of [pages, entities, operations, evidence, runs] as const) for (const r of await ctx.db.find(c as typeof pages, { applicationId: id })) await ctx.db.delete(c as typeof pages, r.id);
    await ctx.db.delete(applications, id);
    return null;
  },
});
