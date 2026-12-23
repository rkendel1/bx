/**
 * From capabilities to an application. A blueprint freezes chosen operations and workflows with what is known about them.
 * It is complete: a generated application (generator/cli.mjs) needs nothing else from here, no session and no browser.
 * Only checked, published operations with an API behind them qualify: one that drives a page needs a person's browser.
 */
import { fail, s } from "@feltdb/feltkit";
import type { Definition } from "../shared/workflow.js";
import { app, applications, blueprints, evidence, operations, workflows } from "./app.js";
import { who } from "./_lib.js";

const slug = (t: string, max = 30) => t.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/, "") || "app";
const why = (o: any): string | null =>
  o.mechanism.kind !== "http" ? `“${o.title}” works through a page in a person’s browser, so it cannot run in a deployed application.` : o.stage !== "AVAILABLE" ? `“${o.title}” is not available to the workspace.` : null;

export const create = app.mutation({
  access: "everywhere.publish",
  args: { title: s.string({ minLength: 2, maxLength: 60 }), operationIds: s.array(s.string(), { maxItems: 40 }), workflowIds: s.array(s.string(), { maxItems: 10 }) },
  handler: async (ctx, a) => {
    const flows = await Promise.all(a.workflowIds.map(async (id) => (await ctx.db.get(workflows, id)) ?? fail("NOT_FOUND", "No such workflow.")));
    const ids = [...new Set([...a.operationIds, ...flows.flatMap((w) => (w.definition as Definition).steps.flatMap((x) => (x.kind === "operation" ? [x.operation] : [])))])];
    if (!ids.length) fail("INVALID_ARGUMENT", "Choose at least one operation or workflow.");
    const ops = await Promise.all(ids.map(async (id) => (await ctx.db.get(operations, id)) ?? fail("NOT_FOUND", "No such operation."))), refused = ops.map(why).filter(Boolean);
    if (refused.length) fail("FAILED_PRECONDITION", refused.join(" "));
    // Names are unique across the applications it combines: "crm" and "books" may both have a customer.list.
    const sources = new Map<string, { slug: string; name: string; origin: string; api: string }>();
    for (const o of ops) {
      const api = (o.mechanism as { origin: string }).origin, key = `${o.applicationId} ${api}`;
      if (sources.has(key)) continue;
      const x = (await ctx.db.get(applications, o.applicationId))!;
      let name = slug(x.name, 20); for (let n = 2; [...sources.values()].some((v) => v.slug === name); n++) name = `${slug(x.name, 18)}${n}`;
      sources.set(key, { slug: name, name: x.name, origin: x.origin, api });
    }
    const names = new Map(ops.map((o) => [o.id, `${sources.get(`${o.applicationId} ${(o.mechanism as { origin: string }).origin}`)!.slug}.${o.name}`]));
    const document = {
      format: "everywhere-blueprint/1",
      sources: [...sources.values()],
      operations: await Promise.all(ops.map(async (o) => ({
        id: names.get(o.id)!, source: names.get(o.id)!.slice(0, names.get(o.id)!.indexOf(".")), title: o.title, effect: o.effect, mechanism: o.mechanism, input: o.input, output: o.output, limitations: o.limitations, version: o.version, validatedAt: o.validatedAt ?? null,
        evidence: (await ctx.db.find(evidence, { operationId: o.id }, { orderBy: [{ field: "at", direction: "desc" }], limit: 100 })).filter((e) => ["validated", "published"].includes(e.kind)).slice(0, 3).map((e) => ({ kind: e.kind, summary: e.summary, at: e.at })),
      }))),
      workflows: flows.map((w) => ({ id: slug(w.name), name: w.name, description: w.description, version: w.version, definition: { ...(w.definition as Definition), steps: (w.definition as Definition).steps.map((x) => (x.kind === "operation" ? { ...x, operation: names.get(x.operation)! } : x)) } })),
    };
    const name = slug(a.title), last = (await ctx.db.find(blueprints, { name })).reduce((m, b) => Math.max(m, b.version), 0);
    const id = await ctx.db.insert(blueprints, { name, title: a.title.trim(), version: last + 1, document, createdBy: who(ctx), createdAt: Date.now() });
    return { id, name, version: last + 1 };
  },
});

export const list = app.query({
  access: "everywhere.read",
  handler: async (ctx) => {
    const ops = await ctx.db.find(operations, {}), all = await ctx.db.find(blueprints, {}, { orderBy: [{ field: "createdAt", direction: "desc" }] }), sources = await ctx.db.find(applications, {});
    return all.map((b) => {
      const d = b.document as any;
      // An operation that changed since: the generated application should be made again from a new version.
      const stale = d.operations.filter((o: any) => !ops.some((x) => x.stage === "AVAILABLE" && x.version === o.version && (x.mechanism as any).method === o.mechanism.method && (x.mechanism as any).path === o.mechanism.path && sources.find((y) => y.id === x.applicationId)?.origin === d.sources.find((y: any) => y.slug === o.source)?.origin)).map((o: any) => o.title);
      return { id: b.id, name: b.name, title: b.title, version: b.version, createdAt: b.createdAt, createdBy: b.createdBy, sources: d.sources.map((x: any) => x.name), operations: d.operations.length, workflows: d.workflows.length, latest: !all.some((x) => x.name === b.name && x.version > b.version), stale };
    });
  },
});

export const get = app.query({
  access: "everywhere.read",
  args: { id: s.string() },
  handler: async (ctx, { id }) => { const b = await ctx.db.get(blueprints, id); return b ? { name: b.name, title: b.title, version: b.version, createdAt: b.createdAt, ...(b.document as object) } : null; },
});
