import { inputsOf, match, type Definition, type Scope } from "../shared/workflow.js";
import { operations, runs, workflowRuns } from "./app.js";
import { createRun } from "./runs.js";

const TERMINAL = ["succeeded", "failed", "unknown", "denied", "expired"];

/**
 * Moves a workflow on when one of its runs ends, in the same transaction. A step that failed, or whose outcome is not
 * known, stops it: later steps would build on something that did not happen. Someone saying no to one item of several
 * skips that item.
 */
export async function advance(ctx: any, id: string | undefined): Promise<void> {
  if (!id) return;
  const w = await ctx.db.get(workflowRuns, id);
  if (!w || w.status !== "running") return;
  const d = w.definition as Definition, results: Record<string, unknown> = { ...w.results };
  const end = (status: string, error?: string) => ctx.db.patch(workflowRuns, id, { results, status, ...(error ? { error: error.slice(0, 600) } : {}), finishedAt: Date.now() });
  for (let i = w.step; i < d.steps.length; i++) {
    const step = d.steps[i]!, scope: Scope = { $input: w.input, ...results };
    try {
      if (step.kind === "match") { results[step.id] = match(step, scope); continue; }
      const mine = (await ctx.db.find(runs, { workflowRunId: id })).filter((r: any) => r.stepId === step.id).sort((a: any, b: any) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
      if (!mine.length) {
        const inputs = inputsOf(step, scope), operation = await ctx.db.get(operations, step.operation);
        if (!operation) return void (await end("failed", `Step ${step.id} uses an operation that no longer exists.`));
        if (!inputs.length) { results[step.id] = []; continue; }
        for (const input of inputs) await createRun(ctx, { operation, input, purpose: "use", person: w.person, requestedBy: "workflow", workflowRunId: id, stepId: step.id, ...(w.askId ? { askId: w.askId } : {}), reason: `${w.workflowName}: step ${step.id}` });
        return void (await ctx.db.patch(workflowRuns, id, { results, step: i }));
      }
      if (mine.some((r: any) => !TERMINAL.includes(r.status))) return void (await ctx.db.patch(workflowRuns, id, { results, step: i }));
      const bad = mine.find((r: any) => ["failed", "unknown", "expired"].includes(r.status)) ?? (step.each ? null : mine.find((r: any) => r.status === "denied"));
      if (bad) return void (await end(bad.status === "denied" ? "stopped" : "failed", bad.status === "denied" ? `Stopped at step ${step.id}: you said no.` : `Step ${step.id}: ${bad.error ?? bad.status}`));
      const outputs = mine.filter((r: any) => r.status === "succeeded").map((r: any) => r.output);
      results[step.id] = step.each ? outputs : outputs[0];
    } catch (error) {
      return void (await end("failed", (error as Error).message));
    }
  }
  await end("succeeded");
}
