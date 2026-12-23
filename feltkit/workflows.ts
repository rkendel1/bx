/** Named sequences over available operations, across one application or several (shared/workflow.ts). */
import { fail, s } from "@feltdb/feltkit";
import { problems, type Definition } from "../shared/workflow.js";
import { app, applications, operations, workflowRuns, workflows } from "./app.js";
import { bounded, who } from "./_lib.js";
import { advance } from "./_workflows.js";

const available = async (ctx: any): Promise<Set<string>> => new Set((await ctx.db.find(operations, { stage: "AVAILABLE" })).map((o: any) => o.id));

export const save = app.mutation({
  access: "everywhere.publish",
  args: { id: s.optional(s.string()), name: s.string({ minLength: 1, maxLength: 80 }), description: s.string({ maxLength: 500 }), definition: s.unknown() },
  returns: s.string(),
  handler: async (ctx, a) => {
    const definition = bounded(a.definition as Definition, 60_000, "The workflow"), wrong = problems(definition, await available(ctx));
    if (wrong.length) fail("INVALID_ARGUMENT", wrong.join(" "));
    const row = { name: a.name.trim(), description: a.description.trim(), definition, createdBy: who(ctx), updatedAt: Date.now() };
    if (!a.id) return ctx.db.insert(workflows, { ...row, version: 1 });
    const old = await ctx.db.get(workflows, a.id);
    if (!old) fail("NOT_FOUND", "No such workflow.");
    await ctx.db.patch(workflows, a.id, { ...row, version: old.version + 1 });
    return a.id;
  },
});

export async function startWorkflow(ctx: any, workflow: any, input: Record<string, unknown>, person: { id: string; name: string }, askId?: string): Promise<string> {
  const d = workflow.definition as Definition, wrong = problems(d, await available(ctx));
  if (wrong.length) fail("FAILED_PRECONDITION", `${workflow.name} cannot run now. ${wrong.join(" ")}`);
  const missing = d.inputs.filter((i) => input[i] === undefined || input[i] === "");
  if (missing.length) fail("INVALID_ARGUMENT", `${workflow.name} needs ${missing.join(", ")}.`);
  const id = await ctx.db.insert(workflowRuns, { workflowId: workflow.id, workflowName: workflow.name, definition: d, input: bounded(input, 20_000, "The input"), results: {}, step: 0, status: "running", person, personId: person.id, ...(askId ? { askId } : {}), createdAt: Date.now() });
  await advance(ctx, id);
  return id;
}

export const start = app.mutation({
  access: "everywhere.operate",
  args: { id: s.string(), input: s.record(s.unknown()) },
  returns: s.string(),
  handler: async (ctx, a) => {
    const w = await ctx.db.get(workflows, a.id);
    if (!w) fail("NOT_FOUND", "No such workflow.");
    return startWorkflow(ctx, w, a.input as Record<string, unknown>, who(ctx));
  },
});

export const list = app.query({
  access: "everywhere.read",
  handler: async (ctx) => {
    const ops = new Map((await ctx.db.find(operations, {})).map((o) => [o.id, o])), apps = new Map((await ctx.db.find(applications, {})).map((a) => [a.id, a.name])), usable = await available(ctx);
    return (await ctx.db.find(workflows, {}, { orderBy: [{ field: "name", direction: "asc" }] })).map((w) => {
      const d = w.definition as Definition, used = d.steps.flatMap((st) => (st.kind === "operation" ? [ops.get(st.operation)] : []));
      return { ...w, applications: [...new Set(used.map((o) => (o ? apps.get(o.applicationId)! : "an application no longer known")))], problems: problems(d, usable) };
    });
  },
});

export const history = app.query({
  access: "everywhere.read",
  handler: async (ctx) => {
    const all = await ctx.db.find(workflowRuns, { personId: who(ctx).id }, { orderBy: [{ field: "createdAt", direction: "desc" }], limit: 20 }), ops = new Map((await ctx.db.find(operations, {})).map((o) => [o.id, o]));
    return all.map((w) => ({ ...w, about: Object.fromEntries((w.definition as Definition).steps.flatMap((x) => { const o = x.kind === "operation" ? ops.get(x.operation) : undefined; return o ? [[x.id, { title: o.title, effect: o.effect }]] : []; })) }));
  },
});
