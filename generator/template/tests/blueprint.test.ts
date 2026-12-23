/** The application's own definition holds together, without a network: run with `npm test`. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { blueprint } from "../feltkit/blueprint.js";
import { problems } from "../shared/workflow.js";

test("every workflow uses only operations this application has", () => {
  const ids = new Set(blueprint.operations.map((o) => o.id));
  for (const w of blueprint.workflows) assert.deepEqual(problems(w.definition, ids), [], w.name);
});
test("every operation was checked before it was generated, and says how", () => {
  for (const o of blueprint.operations) assert.ok(o.evidence.some((e) => e.kind === "validated"), o.id);
});
