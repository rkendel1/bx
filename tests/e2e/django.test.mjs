/** Target 3: an application with no API and no adapter (Django's admin): only its pages and its forms. */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { after, before, test } from "node:test";
import { browser, extension, instance, join_, records, sleep, until } from "./lib.mjs";
import { drive, SHOTS } from "./panel.mjs";
import { django } from "./targets/third-party.mjs";

let i, b, d, page, panel, r, p;
before(async () => {
  mkdirSync(SHOTS, { recursive: true });
  [i, d] = await Promise.all([instance({ port: 3703 }), django()]);
  b = await browser({ display: 94, extension: extension(i.url) }); page = await d.signIn(b.context);
  panel = await b.panel(); await join_(panel, "Ada", "Acme"); r = await records(b, i.url); p = drive({ b, panel, r }); await p.allow(d.url);
});
after(async () => { await p?.shot("django-last").catch(() => {}); await b?.close(); await Promise.all([d?.close(), i?.close()]); });

test("its lists and forms are understood from the pages and their labels", async () => {
  const at = `${d.url}/admin/orders/supplier/`;
  for (const u of [at, `${at}2/change/`, `${at}add/`]) { await page.goto(u); await until(u, async () => (await r.app(d.url))?.pages.some((x) => u.replace("/2/", "/{id}/").endsWith(x.path))); }
  const a = await until("its operations", async () => { const x = await r.app(d.url), own = x.operations.filter((o) => o.entity === "supplier"); if (own.length !== 3) throw new Error(x.operations.map((o) => o.name).join()); return x; });
  assert.deepEqual(a.operations.filter((o) => o.entity === "supplier").map((o) => o.name), ["supplier.add", "supplier.edit", "supplier.rows"]);
  assert.deepEqual((await p.op(d.url, "supplier.edit")).input.properties.status.options, ["Active", "Paused"]);
  const stored = JSON.stringify(a), leak = /csrf|Birk/i.exec(stored);
  assert.equal(leak && stored.slice(leak.index - 120, leak.index + 60), null, "neither the form's token nor a record's name is stored");
});

test("rows are read from the page, and a form is submitted as the person, then read back", async () => {
  const rows = await p.checkAndPublish(d.url, "Read the supplier table", "supplier.rows"); assert.equal(rows.output.length, 3);
  const edit = await p.checkAndPublish(d.url, "Edit supplier", "supplier.edit", { id: "2", status: "Active", payment_days: "21" });
  assert.equal(edit.verified, true); assert.deepEqual(d.rows()[1], { id: 2, name: "Birk Paper", city: "Bergen", status: "active", payment_days: 21 });
  const add = await p.checkAndPublish(d.url, "Add supplier", "supplier.add", { name: "Dale Timber", city: "Voss" });
  assert.equal(add.verified, true); assert.equal(d.rows().at(-1).name, "Dale Timber"); await p.shot("django-added");
});

test("a refused form changes nothing, and an ended session is said to be one", async () => {
  await p.open("Edit supplier"); await p.fill({ id: "2", payment_days: "-5" }); await panel.getByRole("button", { name: "Prepare" }).click(); await panel.getByRole("button", { name: "Approve" }).click();
  await p.latest("failed"); assert.equal(d.rows()[1].payment_days, 21);
  await b.context.clearCookies({ domain: "127.0.0.3" }); await p.open("Read the supplier table"); await panel.getByRole("button", { name: "Run", exact: true }).click();
  assert.match((await p.latest("failed")).error, /no longer|sign in|not finish/i); await sleep(100); assert.deepEqual(b.errors, []);
});
