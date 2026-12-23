import assert from "node:assert/strict";
import { test } from "node:test";
import { drafts, operationFromForm, operationFromRequest, recordsIn } from "../../shared/discovery/infer.js";
import { describeQuery, fillPath, isPrivatePath, templateOf } from "../../shared/discovery/paths.js";
import { KnownIds } from "../../shared/discovery/paths.js";
import { structural } from "../../shared/discovery/page.js";
import { isSensitiveName, looksSecret, redact } from "../../shared/discovery/redact.js";
import { cleanShape, mergeShape, mismatches, shapeOf } from "../../shared/discovery/shape.js";
import type { PageSnapshot, RequestObservation } from "../../shared/discovery/types.js";
import { inputsOf, match, problems, same, type Definition } from "../../shared/workflow.js";

const page = (over: Partial<PageSnapshot> = {}): PageSnapshot => ({ origin: "https://crm.test", path: "/customers", title: "Customers", heading: "Customers", kind: "list", landmarks: [], navigation: [], forms: [], tables: [], controls: [], ...over });
const request = (over: Partial<RequestObservation> = {}): RequestObservation => ({ method: "GET", origin: "https://crm.test", path: "/api/customers", pathParams: [], query: [], status: 200, response: shapeOf([{ id: 1, name: "Acme", account_id: 4 }]), appAuth: "browser", ...over });

test("a shape never holds a value", () => {
  const text = JSON.stringify(shapeOf({ id: 7, name: "Grace Hopper", email: "grace@navy.test", password: "hunter22", items: [{ sku: "ABC-991" }] }));
  for (const value of ["Grace", "navy", "hunter22", "ABC-991"]) assert.ok(!text.includes(value), value);
  assert.ok(shapeOf({ password: "x" }).properties!["password"]!.sensitive);
});

test("secrets are recognized by name and by look, and redacted", () => {
  for (const n of ["password", "api_key", "apiKey", "access_token", "csrfmiddlewaretoken", "ssn", "card_number"]) assert.ok(isSensitiveName(n), n);
  for (const n of ["name", "status", "description", "city"]) assert.ok(!isSensitiveName(n), n);
  assert.ok(looksSecret("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"));
  assert.equal(looksSecret("Quarterly review with Acme"), false);
  assert.deepEqual(redact({ name: "Acme", password: "p" }), { name: "Acme", password: "[redacted]" });
});

test("paths become templates, and only fill with what fits in one segment", () => {
  assert.equal(templateOf("/api/customers/42/orders/9").path, "/api/customers/{customerId}/orders/{id}");
  assert.equal(fillPath("/api/customers/{customerId}", { customerId: "a b" }), "/api/customers/a%20b");
  for (const bad of ["..", ".", ""]) assert.throws(() => fillPath("/api/customers/{customerId}", { customerId: bad }), bad);
  assert.ok(!fillPath("/a/{x}", { x: "1/../../admin" }).includes("/admin"));
  assert.ok(isPrivatePath("/oauth/token") && isPrivatePath("/api/login") && !isPrivatePath("/api/customers"));
  assert.deepEqual(describeQuery("page=2&q=acme&status=open").map((q) => q.role), ["page", "search", "filter"]);
});

test("a field missing from one observation is optional; a changed type is seen", () => {
  const both = mergeShape(shapeOf({ id: 1, name: "a" }), shapeOf({ id: 2 }));
  assert.deepEqual(both.required, ["id"]);
  assert.deepEqual(mismatches({ id: 3 }, both), []);
  assert.ok(mismatches({ name: "x" }, both).length);
  assert.ok(mismatches({ id: 1, name: "a", extra: 1 }, both, { strict: true }).length, "strict input refuses what was never seen");
});

test("a shape from outside is rebuilt from known parts", () => {
  const c = cleanShape({ type: "object", evil: "x", properties: { a: { type: "string", example: "secret value" }, __proto__: { type: "string" } } });
  assert.ok(!JSON.stringify(c).includes("secret value") && !JSON.stringify(c).includes("evil"));
});

test("requests become candidates with honest limits", () => {
  const read = operationFromRequest(request(), "https://crm.test")!;
  assert.equal(read.name, "customer.list"); assert.equal(read.effect, "read");
  const signed = operationFromRequest(request({ appAuth: "header" }), "https://crm.test")!;
  assert.match(signed.limitations.join(), /not read or copied/);
  const write = operationFromRequest(request({ method: "POST", status: 201, request: shapeOf({ name: "x", password: "y" }) }), "https://crm.test")!;
  assert.equal(write.effect, "write"); assert.ok(!("password" in write.input.properties!));
  const action = operationFromRequest(request({ method: "POST", path: "/api/orders/{orderId}/ship", pathParams: ["orderId"] }), "https://crm.test")!;
  assert.equal(action.name, "order.ship");
  assert.equal(operationFromRequest(request({ status: 403 }), "https://crm.test"), null, "a refused request supports nothing");
  assert.equal(recordsIn(shapeOf({ data: [{ id: 1 }], total: 1 }))!.at, "/data");
});

test("tables and forms become operations; sign-in forms never do", () => {
  const p = page({ tables: [{ key: "t", title: "Users", columns: ["Name", "Email"], rows: 3 }], forms: [
    { key: "new", title: "Add", method: "POST", action: "/customers", submits: ["Save"], fields: [{ name: "name", label: "Name", type: "text", required: true }, { name: "tags", label: "Tags", type: "multi", required: false }] },
    { key: "login", title: "Sign in", method: "POST", action: "/login", submits: ["Sign in"], fields: [{ name: "user", label: "User", type: "text", required: true }, { name: "password", label: "Password", type: "password", required: true, sensitive: true }] },
  ] });
  const { operations, entities } = drafts(p, []);
  assert.deepEqual(operations.map((o) => o.draft.mechanism.kind), ["table", "form"]);
  assert.deepEqual((operations[1]!.draft.mechanism as any).fields, ["name"]);
  assert.match(operations[1]!.draft.limitations.join(), /Tags/);
  assert.equal(operationFromForm(p, p.forms[1]!, []), null);
  assert.ok(entities.length);
});

test("workflows: refs, matching by identifier, and no guessing", () => {
  const d: Definition = { inputs: [], steps: [
    { id: "crm", kind: "operation", operation: "a", input: {} }, { id: "books", kind: "operation", operation: "b", input: {} },
    { id: "diff", kind: "match", left: { from: "crm" }, right: { from: "books", at: "/data" }, on: ["ref", "customer_ref"], compare: [["total", "amount"]] },
    { id: "fix", kind: "operation", operation: "c", each: { from: "diff", at: "/differences" }, input: { id: { from: "$item", at: "/right/id" }, amount: { from: "$item", at: "/left/total" } } },
  ] };
  assert.deepEqual(problems(d, new Set(["a", "b", "c"])), []);
  assert.ok(problems(d, new Set(["a", "b"])).length);
  assert.ok(problems({ inputs: [], steps: [{ id: "x", kind: "operation", operation: "a", input: { v: { from: "later" } } }] }, new Set(["a"])).length);
  const scope: any = { $input: {}, crm: [{ ref: "A1", total: 1200 }, { ref: "A2", total: 5 }, { ref: "A3", total: 1 }, { ref: "D", total: 1 }], books: { data: [{ id: 9, customer_ref: "a1", amount: "1,200.00" }, { id: 8, customer_ref: "A2", amount: 7 }, { id: 7, customer_ref: "Z", amount: 1 }, { id: 1, customer_ref: "D", amount: 1 }, { id: 2, customer_ref: "D", amount: 2 }] } };
  const m = (scope.diff = match(d.steps[2] as any, scope));
  assert.equal(m.matched, 1); assert.equal(m.differences.length, 1); assert.equal(m.onlyLeft.length, 1); assert.equal(m.onlyRight.length, 1); assert.deepEqual(m.ambiguous, ["d"]);
  assert.deepEqual(inputsOf(d.steps[3] as any, scope), [{ id: 8, amount: 5 }]);
  assert.ok(same("$1,200.00", 1200) && !same("007", 7) && !same("", 0));
});

test("identifiers that do not look like one are learned from the application's own answers", () => {
  const ids = new KnownIds();
  assert.equal(templateOf("/api/customers/c1", ids).path, "/api/customers/c1");
  ids.learn("customers", "c1"); ids.learn("projects", "apollo");
  assert.equal(templateOf("/crm/customers/c1", ids).path, "/crm/customers/{id}");
  assert.equal(templateOf("/api/projects/apollo/tasks", ids).path, "/api/projects/{id}/tasks");
  assert.equal(templateOf("/apollo", ids).path, "/apollo", "a word is an identifier only where it was one");
});

test("the page of one record does not carry the record's name", () => {
  const p = structural(page({ path: "/customers/{id}", title: "Acme Tools | CRM", heading: "Acme Tools", forms: [{ key: "edit", title: "Acme Tools", method: "NONE", action: "/customers/{id}", fields: [], submits: ["Save"] }] }));
  assert.ok(!JSON.stringify(p).includes("Acme")); assert.equal(p.title, "CRM");
});
