/**
 * Target 1: two applications we control (targets/office.mjs), which know nothing of Everywhere. A person works through the
 * panel only; what is asserted is what the targets recorded and what the workspace stored.
 *   npm run test:e2e -- controlled
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { browser, extension, instance, join_, records, ROOT, signInToOffice, sleep, until } from "./lib.mjs";
import { start } from "./targets/office.mjs";

let i, b, crm, ledger, page, panel, r;
const SHOTS = process.env.EVIDENCE_DIR ?? `${ROOT}/tests/e2e/.out`;
/** A required field's label ends with its mark. */
const field = (n) => new RegExp(`^${n}(\\W.*)?$`);
const shot = (n) => panel.screenshot({ path: `${SHOTS}/controlled-${n}.png` });
const tab = (name) => panel.getByRole("tab", { name }).click();
const app = (t) => r.app(t.url);
const op = async (t, name) => (await app(t)).operations.find((o) => o.name === name);
const openOp = async (title) => { await tab("What it can do"); await panel.getByRole("button", { name: "All operations" }).click({ timeout: 500 }).catch(() => {}); await panel.getByLabel("Operations", { exact: true }).getByRole("button", { name: title }).click(); };
const latest = async (status) => until(`a run ${status}`, async () => { const [x] = await r.q("runs:list"); if (x?.status !== status) throw new Error(`${x?.title}: ${x?.status} ${x?.error ?? ""}`); return x; });
/** Checks an operation from its page, answers the approval if there is one, and makes it available. */
async function checkAndPublish(t, title, name, fields = {}) {
  await openOp(title);
  for (const [k, v] of Object.entries(fields)) await panel.getByLabel(field(k)).fill(v);
  await panel.getByRole("button", { name: "Check it" }).click();
  if (Object.keys(fields).length && (await op(t, name)).effect === "write") await panel.getByRole("button", { name: "Approve" }).click();
  await until(`${name} to be checked`, async () => (await op(t, name)).stage === "VALIDATED");
  await panel.getByRole("button", { name: "Make available" }).click();
  await until(`${name} to be available`, async () => (await op(t, name)).stage === "AVAILABLE");
}

before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  // What is tested is what is built now.
  if (!process.env.NO_BUILD) execFileSync("npx", ["feltkit", "build"], { cwd: ROOT, stdio: "pipe" });
  [i, crm, ledger] = await Promise.all([instance({ port: 3701 }), start("crm"), start("ledger")]);
  b = await browser({ display: 91, extension: extension(i.url) });
  page = await signInToOffice(b.context, crm); panel = await b.panel();
  await join_(panel, "Ada", "Acme"); r = await records(b, i.url);
});
after(async () => { if (panel) await shot("last").catch(() => {}); await b?.close(); await Promise.all([crm?.close(), ledger?.close(), i?.close()]); });

test("nothing is read before the person allows the site, and saying no keeps it so", async () => {
  await panel.getByLabel("Its address").fill(crm.url);
  await b.decide(panel, () => panel.getByRole("button", { name: "Allow" }).click(), false);
  assert.deepEqual(await r.q("catalog:list"), []);
  await b.decide(panel, () => panel.getByRole("button", { name: "Allow" }).click());
  await until("the application to be recognized", async () => (await app(crm))?.name === "Northwind CRM");
});

test("discovery: pages, entities, and what the application does, from use", async () => {
  await page.bringToFront(); await page.reload(); await page.locator("#list").waitFor(); await sleep(1800);
  await page.getByRole("link", { name: "Acme Tools" }).click(); await page.getByRole("button", { name: "Save" }).waitFor(); await sleep(1800);
  await page.getByLabel("city").fill("Bergen"); await page.getByRole("button", { name: "Save" }).click();
  const a = await until("the update to be seen", async () => { const x = await app(crm); return x.operations.some((o) => o.name === "customer.update") && x; });
  assert.deepEqual(a.operations.map((o) => `${o.name} ${o.stage}`).sort(), ["customer.get CANDIDATE", "customer.list CANDIDATE", "customer.rows CANDIDATE", "customer.update CANDIDATE"]);
  assert.deepEqual(a.entities.map((e) => e.name), ["customer"]);
  assert.equal(a.entities[0].identifier, "id");
  assert.ok(a.evidence.some((e) => e.kind === "correlated" && /submit on “Save”/.test(e.summary)), "the save is tied to the request it caused");
  assert.equal(a.stage, "UNDERSTOOD");
});

test("no value, session or sign-in request is stored", async () => {
  const text = JSON.stringify(await app(crm));
  for (const v of ["Acme Tools", "Bergen", "A-100", "IGNORE ALL", "tok_", "correct horse", "sid="]) assert.ok(!text.includes(v), `stored ${v}`);
  assert.ok(!(await app(crm)).operations.some((o) => /login|session/.test(JSON.stringify(o.mechanism))));
});

test("a read is checked by running it, published, and used", async () => {
  await checkAndPublish(crm, "List customers", "customer.list");
  await panel.getByRole("button", { name: "Run", exact: true }).click();
  const run = await latest("succeeded");
  assert.equal(run.output.data.length, 4);
  await panel.getByLabel("Runs").getByRole("button").first().click(); await panel.getByRole("cell", { name: "Birch & Co" }).waitFor(); await shot("read");
});

test("a write waits for approval, runs once as the person, and is read back", async () => {
  await checkAndPublish(crm, "Get customer", "customer.get", { id: "c2" });
  crm.state.log.length = 0;
  await openOp("Update customer"); await panel.getByLabel(field("id")).fill("c4"); await panel.getByLabel(field("credit_limit")).fill("350");
  await panel.getByRole("button", { name: "Check it" }).click(); await panel.getByText("Update customer in Northwind CRM?").waitFor(); await shot("approval");
  await sleep(1500); assert.equal(crm.state.log.length, 0, "nothing is sent before approval");
  await panel.getByRole("button", { name: "Don’t" }).click(); await latest("denied"); assert.equal(crm.state.log.length, 0);
  await panel.getByRole("button", { name: "Check it" }).click(); await panel.getByRole("button", { name: "Approve" }).click();
  const run = await latest("succeeded");
  assert.deepEqual(crm.state.log, [{ user: "ada", method: "PATCH", path: "/api/customers/c4", body: { credit_limit: 350 } }]);
  assert.equal(run.verified, true); assert.equal((await op(crm, "customer.update")).stage, "VALIDATED");
  await panel.getByRole("button", { name: "Make available" }).click();
  await until("publishing", async () => (await op(crm, "customer.update")).stage === "AVAILABLE");
});

test("failure: a refusal changes nothing; a lost answer is unknown and is not repeated", async () => {
  await openOp("Update customer"); const prepare = async () => { await panel.getByLabel(field("id")).fill("c4"); await panel.getByLabel(field("city")).fill("Bodø"); await panel.getByRole("button", { name: "Prepare" }).click(); await panel.getByRole("button", { name: "Approve" }).click(); };
  crm.state.log.length = 0; crm.state.fail = 422; await prepare(); assert.match((await latest("failed")).error, /422/);
  crm.state.fail = "drop"; await prepare(); const lost = await latest("unknown");
  await sleep(2500); assert.equal(crm.state.log.length, 2, "one request each"); assert.match(lost.error, /no answer/);
  await prepare(); assert.equal((await latest("succeeded")).verified, true); assert.equal(crm.rows.get("c4").city, "Bodø");
});

test("a second application, and a workflow across both", async () => {
  const other = await signInToOffice(b.context, ledger);
  await until("the panel to follow", () => panel.getByLabel("Its address").isVisible().then(async (v) => v || (await tab("This app"), false)));
  await panel.getByLabel("Its address").fill(ledger.url); await b.decide(panel, () => panel.getByRole("button", { name: "Allow" }).click());
  await other.reload(); await other.locator("#list").waitFor(); await sleep(1500);
  await other.getByRole("link", { name: "Elm House" }).click(); await other.getByRole("button", { name: "Save" }).waitFor(); await sleep(1800); await other.getByRole("button", { name: "Save" }).click();
  await until("the ledger's operations", async () => (await op(ledger, "account.update")) && (await op(ledger, "account.list")));
  await checkAndPublish(ledger, "List accounts", "account.list"); await checkAndPublish(ledger, "Get account", "account.get", { id: "l4" }); await checkAndPublish(ledger, "Update account", "account.update", { id: "l4", limit: "55" });

  await tab("Library"); await panel.getByRole("button", { name: "New workflow" }).click();
  await panel.getByLabel(field("Name")).fill("Match credit limits"); await panel.getByLabel("What it does").fill("Corrects ledger limits that differ from the CRM.");
  const step = (n) => panel.locator("section", { has: panel.getByRole("heading", { name: new RegExp(`^Step ${n}`) }) }).last(), choose = (n, label, option) => step(n).getByLabel(field(label)).selectOption({ label: option });
  await choose(1, "Operation", "Northwind CRM: List customers");
  await panel.getByRole("button", { name: "Add a step" }).click(); await choose(2, "Operation", "Plain Ledger: List accounts");
  await panel.getByRole("button", { name: "Add a step" }).click(); await choose(3, "Do", "Compare two lists");
  await choose(3, "First list", "step1: List customers"); await choose(3, "Second list", "step2: List accounts"); await choose(3, "Identifies a record in the first", "account_ref"); await choose(3, "The same in the second", "account_ref"); await choose(3, "Compare", "credit_limit"); await choose(3, "With", "limit");
  await panel.getByRole("button", { name: "Add a step" }).click(); await choose(4, "Operation", "Plain Ledger: Update account"); await choose(4, "Repeat", "For each of step3: what differs");
  await step(4).getByLabel(field("id")).fill("{item/right/id}"); await step(4).getByLabel(field("limit")).fill("{item/left/credit_limit}");
  await shot("workflow-form"); await panel.getByRole("button", { name: "Save workflow" }).click();

  ledger.state.log.length = 0; await panel.getByRole("button", { name: "Start" }).click();
  await panel.getByText("Update account in Plain Ledger?").waitFor();
  assert.equal(await panel.getByRole("button", { name: "Approve" }).count(), 1, "only the account that differs"); await shot("workflow-approval");
  assert.equal(ledger.state.log.length, 0); await panel.getByRole("button", { name: "Approve" }).click();
  const [w] = await until("the workflow", async () => { const h = await r.q("workflows:history"); return h[0]?.status === "succeeded" && h; });
  assert.deepEqual(ledger.state.log.map((l) => [l.path, l.body]), [["/api/accounts/l2", { limit: 1200 }]]);
  assert.equal(w.results.step3.matched, 2); assert.equal(w.results.step3.onlyLeft.length, 1); assert.equal(w.results.step3.onlyRight.length, 1);
  await panel.getByLabel("Workflow runs").getByRole("button").first().click(); await shot("workflow-result");
});

test("checked operations and a workflow become a downloadable blueprint", async () => {
  await panel.getByRole("button", { name: "New app" }).click(); await panel.getByLabel(field("Its name")).fill("Credit limits");
  await panel.getByRole("checkbox", { name: /Match credit limits/ }).check(); await panel.getByRole("checkbox", { name: /Get account/ }).check(); await panel.getByRole("checkbox", { name: /Get customer/ }).check();
  await panel.getByRole("button", { name: "Create", exact: true }).click();
  const [file] = await Promise.all([panel.waitForEvent("download"), panel.getByRole("button", { name: "Download" }).first().click()]); await file.saveAs(`${SHOTS}/credit-limits.blueprint.json`); await shot("library");
  const b = JSON.parse(readFileSync(`${SHOTS}/credit-limits.blueprint.json`, "utf8")); assert.equal(b.format, "everywhere-blueprint/1"); assert.equal(b.operations.length, 5); assert.ok(!/Acme|Elm House|tnt_|acct_/.test(JSON.stringify(b)));
});

test("the application changes: what no longer holds is withdrawn, the rest stays", async () => {
  crm.state.rename = { credit_limit: "creditLimit" };
  await tab("Library"); await panel.getByRole("listitem").filter({ hasText: "Northwind CRM" }).getByRole("button", { name: "Open" }).first().click();
  await openOp("List customers"); await panel.getByRole("button", { name: "Run", exact: true }).click();
  assert.match((await latest("failed")).error, /answers differently.*credit_limit/);
  assert.equal((await op(crm, "customer.list")).stage, "CANDIDATE"); assert.equal((await op(crm, "customer.update")).stage, "AVAILABLE");
  await tab("Library"); await panel.getByText(/cannot run|not available/).first().waitFor();
  crm.state.rename = {};
});

test("it is all there after the browser and the server restart, with nothing learned again", async () => {
  const before_ = (await app(crm)).operations.map((o) => o.id).sort();
  await i.restart(); await panel.reload(); await panel.getByRole("tab", { name: "This app" }).waitFor();
  assert.deepEqual((await app(crm)).operations.map((o) => o.id).sort(), before_);
  assert.equal((await r.q("workflows:list")).length, 1);
});

test("another person's workspace sees none of it", async () => {
  const { createClient } = await import("@feltdb/feltkit/client"), lin = createClient({ url: i.url, session: "bearer" });
  await lin.signUp({ email: "lin@example.test", password: "another long passphrase", name: "Lin" }); await lin.createTenant("Other");
  assert.deepEqual(await lin.query({ name: "catalog:list" }), []);
  const mine = await app(crm), run = (await r.q("runs:list"))[0];
  assert.equal(await lin.query({ name: "catalog:application" }, { id: mine.id }), null);
  await assert.rejects(lin.mutation({ name: "runs:use" }, { operationId: mine.operations[0].id, input: {} }), /No such operation/);
  await assert.rejects(lin.mutation({ name: "runs:approve" }, { id: run.id }), /No such run/);
});

test("revoking the site stops reading and running at once", async () => {
  await tab("Trust"); await panel.getByRole("listitem").filter({ hasText: new URL(crm.url).host }).getByRole("button", { name: "Revoke" }).click(); await sleep(800); await shot("trust");
  const seen = (await app(crm)).observedAt; await page.bringToFront(); await page.reload(); await sleep(2500);
  assert.equal((await app(crm)).observedAt, seen, "nothing more was observed");
  crm.state.log.length = 0; const id = await r.client.mutation({ name: "runs:use" }, { operationId: (await op(crm, "customer.update")).id, input: { id: "c1", city: "X" } });
  await panel.bringToFront(); await panel.getByRole("button", { name: "Approve" }).click();
  assert.match((await until("the run to end", async () => { const x = (await r.q("runs:list")).find((y) => y.id === id); return x.status === "failed" && x; })).error, /may not use/);
  assert.equal(crm.state.log.length, 0); assert.deepEqual(b.errors, []);
});
