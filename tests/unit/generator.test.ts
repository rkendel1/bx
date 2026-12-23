/** From checked operations to an application's source, through the real workspace functions. */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTestApp } from "@feltdb/feltkit/testing";
import { api } from "../../feltkit/_generated/api.js";
// @ts-expect-error A plain script.
import { files, generate } from "../../generator/cli.mjs";
import { shapeOf } from "../../shared/discovery/shape.js";

const page = (origin: string, title: string, collection: string) => ({ origin, path: `/${collection}`, title: `${collection} | ${title}`, heading: collection, kind: "list" as const, landmarks: [], navigation: [], forms: [], controls: [], tables: [] });
const customer = { id: "c1", name: "Acme", account_ref: "A-1", credit_limit: 5 }, account = { id: "l1", holder: "Acme", account_ref: "A-1", limit: 4 };

async function workspace() {
  const t: any = await createTestApp(), w = await t.provisionTenant("Acme", "ada"), ada = t.as("ada", { tenant: w.id });
  const learn = async (origin: string, title: string, collection: string, record: Record<string, unknown>, change: object) => {
    const r = (method: "GET" | "PATCH", path: string, response: unknown, request?: unknown) => ({ method, origin, path, pathParams: path.includes("{") ? ["id"] : [], query: [], status: 200, response: shapeOf(response), ...(request ? { request: shapeOf(request) } : {}), appAuth: "browser" as const });
    const { applicationId } = await ada.mutation(api.discovery.observe, { batch: { page: page(origin, title, collection), requests: [r("GET", `/api/${collection}`, { data: [record] }), r("GET", `/api/${collection}/{id}`, record), r("PATCH", `/api/${collection}/{id}`, record, change)] } });
    const ops: any[] = (await ada.query(api.catalog.application, { id: applicationId })).operations;
    for (const o of ops) {
      const write = o.effect === "write", id = await ada.mutation(api.runs.check, { operationId: o.id, input: o.mechanism.path.includes("{") ? { id: record["id"], ...(write ? change : {}) } : {} });
      if (write) await ada.mutation(api.runs.approve, { id });
      await ada.mutation(api.runs.claim, { id });
      await ada.mutation(api.runs.settle, { id, outcome: "succeeded", output: o.mechanism.path.includes("{") ? record : { data: [record] }, evidence: ["It answered 200."], ...(write ? { verified: true } : {}) });
      await ada.mutation(api.catalog.publish, { id: o.id });
    }
    return Object.fromEntries(ops.map((o) => [o.name, o.id])) as Record<string, string>;
  };
  const crm = await learn("https://crm.test", "Northwind CRM", "customers", customer, { credit_limit: 5 }), books = await learn("https://ledger.test", "Plain Ledger", "accounts", account, { limit: 4 });
  const workflowId = await ada.mutation(api.workflows.save, { name: "Match credit limits", description: "Corrects ledger limits.", definition: { inputs: [], steps: [
    { id: "crm", kind: "operation", operation: crm["customer.list"]!, input: {} }, { id: "ledger", kind: "operation", operation: books["account.list"]!, input: {} },
    { id: "compared", kind: "match", left: { from: "crm", at: "/data" }, right: { from: "ledger", at: "/data" }, on: ["account_ref", "account_ref"], compare: [["credit_limit", "limit"]] },
    { id: "correct", kind: "operation", operation: books["account.update"]!, each: { from: "compared", at: "/differences" }, input: { id: { from: "$item", at: "/right/id" }, limit: { from: "$item", at: "/left/credit_limit" } } } ] } });
  return { ada, crm, books, workflowId: typeof workflowId === "string" ? workflowId : workflowId.id };
}

test("a blueprint is complete, and an application is generated from it, updated without losing changes", async () => {
  const { ada, crm, books, workflowId } = await workspace();
  const made = await ada.mutation(api.blueprints.create, { title: "Credit limits", operationIds: [crm["customer.get"], books["account.get"]], workflowIds: [workflowId] }), b = await ada.query(api.blueprints.get, { id: made.id });
  assert.deepEqual(b.operations.map((o: any) => o.id).sort(), ["northwind-crm.customer.get", "northwind-crm.customer.list", "plain-ledger.account.get", "plain-ledger.account.list", "plain-ledger.account.update"]);
  assert.ok(!/tnt_|acct_|"Acme"/.test(JSON.stringify(b)), "nothing of the workspace or its people");

  const dir = process.env["GENERATED_DIR"] ?? join(mkdtempSync(join(tmpdir(), "generated-")), "app"); generate(b, dir);
  for (const f of ["feltkit/app.ts", "feltkit/blueprint.ts", "feltkit/sources.ts", "src/App.tsx", "README.md", ".gitignore"]) assert.ok(existsSync(join(dir, f)), f);
  assert.ok(![...files(b).values()].some((t: any) => /\{\{\w+\}\}/.test(t)), "no placeholder is left");
  if (process.env["GENERATED_DIR"]) return;
  assert.throws(() => generate(b, dir), /--update/);
  const own = "export const rules = { refuse: () => \"no\" };\n"; writeFileSync(join(dir, "feltkit/custom.ts"), own); writeFileSync(join(dir, "src/App.tsx"), "// mine\n");
  const again = generate({ ...b, title: "Credit limits, again", version: 2 }, dir, { update: true });
  assert.equal(readFileSync(join(dir, "feltkit/custom.ts"), "utf8"), own); assert.equal(readFileSync(join(dir, "src/App.tsx"), "utf8"), "// mine\n"); assert.deepEqual(again.beside, ["src/App.tsx"]); assert.match(readFileSync(join(dir, "index.html"), "utf8"), /again/);
});

test("a change in the source marks the blueprint stale; an operation nobody checked cannot be in one", async () => {
  const { ada, crm } = await workspace(); await ada.mutation(api.blueprints.create, { title: "Customers", operationIds: [crm["customer.list"]], workflowIds: [] });
  assert.deepEqual((await ada.query(api.blueprints.list))[0].stale, []);
  await ada.mutation(api.catalog.withdraw, { id: crm["customer.list"] });
  assert.deepEqual((await ada.query(api.blueprints.list))[0].stale, ["List customers"]);
  await assert.rejects(ada.mutation(api.blueprints.create, { title: "More", operationIds: [crm["customer.list"]], workflowIds: [] }), /not available/);
});
