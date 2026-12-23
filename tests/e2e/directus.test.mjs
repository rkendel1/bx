/** Target 2: a real third-party product with a documented API (Directus), used through its own interface. */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { after, before, test } from "node:test";
import { browser, extension, instance, join_, records, sleep, until } from "./lib.mjs";
import { drive, SHOTS } from "./panel.mjs";
import { directus } from "./targets/third-party.mjs";

let i, b, d, page, panel, r, p;
before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  [i, d] = await Promise.all([instance({ port: 3702 }), directus()]);
  b = await browser({ display: 92, extension: extension(i.url) }); page = await d.signIn(b.context);
  panel = await b.panel(); await join_(panel, "Ada", "Acme"); r = await records(b, i.url); p = drive({ b, panel, r }); await p.allow(d.url);
});
after(async () => { await p?.shot("directus-last").catch(() => {}); await b?.close(); await Promise.all([d?.close(), i?.close()]); });

test("its interface is discovered from use, and its own plumbing kept apart", async () => {
  await page.bringToFront(); await page.goto(`${d.url}/admin/content/suppliers`); await page.getByText("Birk Paper").first().waitFor(); await sleep(1800);
  await page.goto(`${d.url}/admin/content/suppliers/2`); const days = page.locator("input[type=number]").first(); await days.fill("20"); await days.press("Tab"); await page.getByRole("button", { name: "Save", exact: true }).click();
  const a = await until("the save to be seen", async () => { const x = await r.app(d.url); return x.operations.some((o) => o.name === "supplier.update") && x; });
  const main = a.operations.filter((o) => !o.background);
  assert.deepEqual(main.map((o) => `${o.name} ${o.mechanism.method ?? o.mechanism.kind} ${o.mechanism.path}`).sort(), ["supplier.get GET /items/suppliers/{id}", "supplier.list GET /items/suppliers", "supplier.rows table /admin/content/suppliers", "supplier.update PATCH /items/suppliers/{id}"]);
  assert.ok(a.operations.length > main.length, "background requests are kept, apart");
  assert.ok(!JSON.stringify(a).includes("Birk Paper")); assert.equal((await d.rest("GET", "/items/suppliers/2")).payment_days, 20);
  await p.tab("What it can do"); await sleep(400); await p.shot("directus-operations");
});

test("a read and an approved write are checked against the real product", async () => {
  const list = await p.checkAndPublish(d.url, "List suppliers", "supplier.list");
  assert.deepEqual(list.output.data.map((x) => x.name), ["Alder Freight", "Birk Paper", "Coast Print"]);
  await p.checkAndPublish(d.url, "Get supplier", "supplier.get", { id: "3" });
  const run = await p.checkAndPublish(d.url, "Update supplier", "supplier.update", { id: "3", payment_days: "60" });
  assert.equal(run.verified, true); assert.deepEqual(await d.rest("GET", "/items/suppliers/3"), { id: 3, name: "Coast Print", city: "Oslo", payment_days: 60 });
  await p.shot("directus-checked"); assert.deepEqual(b.errors.filter((e) => !/ResizeObserver/.test(e)), []);
});

test("a change the product accepts but does not make is not called done", async () => {
  // Directus answers 204 to updating a record that does not exist. Reading back is what notices.
  await p.open("Update supplier"); await p.fill({ id: "999", payment_days: "1" }); await panel.getByRole("button", { name: "Prepare" }).click(); await panel.getByRole("button", { name: "Approve" }).click();
  const run = await p.latest("unknown"); assert.match(run.error, /accepted it, but/); assert.equal(run.verified, false); assert.equal((await d.rest("GET", "/items/suppliers")).length, 3);
});
