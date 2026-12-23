/**
 * Targets 2 and 3: software we did not write, installed from its publisher and started with a fresh database.
 *   directus()  Directus 12.8.0 (npm): a single-page application with a documented REST API.
 *   django()    Django 6.1.4's own admin (PyPI): server-rendered pages and forms, no API at all, nothing made for us.
 * First use installs them under tests/e2e/.targets (or EVERYWHERE_TARGETS): about 700 MB, needs python3.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, sleep } from "../lib.mjs";

const HOME = process.env.EVERYWHERE_TARGETS ?? join(ROOT, "tests/e2e/.targets"), quiet = { stdio: "pipe" };
async function up(url, child, log) {
  for (let i = 0; i < 300; i++) { if (child.exitCode !== null) break; try { if ((await fetch(url, { redirect: "manual" })).status < 500) return; } catch {} await sleep(200); }
  throw new Error(`Did not start:\n${log.join("").slice(-1500)}`);
}
const stop = (child) => () => new Promise((r) => { child.once("exit", r); child.kill(); });

export async function directus(port = 8055) {
  const dir = join(HOME, "directus"), bin = join(dir, "node_modules/.bin/directus"), url = `http://127.0.0.1:${port}`, token = "local-static-token", log = [];
  if (!existsSync(bin)) { mkdirSync(dir, { recursive: true }); execFileSync("npm", ["init", "-y"], { cwd: dir, ...quiet }); execFileSync("npm", ["i", "directus@12.8.0", "--no-audit", "--no-fund"], { cwd: dir, ...quiet }); }
  for (const f of ["data.db", "data.db-wal", "data.db-shm"]) rmSync(join(dir, f), { force: true });
  for (const d of ["uploads", "extensions"]) mkdirSync(join(dir, d), { recursive: true });
  const env = { ...process.env, DB_CLIENT: "sqlite3", DB_FILENAME: join(dir, "data.db"), SECRET: "only-for-this-local-test-0123456789", HOST: "127.0.0.1", PORT: String(port), PUBLIC_URL: url, ADMIN_EMAIL: "owner@example.com", ADMIN_PASSWORD: "correct horse", ADMIN_TOKEN: token, TELEMETRY: "false" };
  execFileSync(bin, ["bootstrap"], { cwd: dir, env, ...quiet });
  const child = spawn(process.execPath, [join(dir, "node_modules/directus/cli.js"), "start"], { cwd: dir, env }); for (const s of [child.stdout, child.stderr]) s.on("data", (d) => log.push(String(d)));
  await up(`${url}/server/ping`, child, log);
  /** Its documented REST API, with its documented static token: how the test sees the truth, not how Everywhere works. */
  const rest = async (method, path, body) => { const r = await fetch(url + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) }); if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`); return r.status === 204 ? null : (await r.json()).data; };
  await rest("POST", "/collections", { collection: "suppliers", meta: { icon: "store" }, schema: {}, fields: [{ field: "id", type: "integer", meta: { hidden: true }, schema: { is_primary_key: true, has_auto_increment: true } }, ...[["name", "string"], ["city", "string"], ["payment_days", "integer"]].map(([field, type]) => ({ field, type, meta: { interface: "input" }, schema: {} }))] });
  await rest("POST", "/items/suppliers", [["Alder Freight", "Oslo", 30], ["Birk Paper", "Bergen", 21], ["Coast Print", "Oslo", 45]].map(([name, city, payment_days]) => ({ name, city, payment_days })));
  return {
    url, token, rest, close: stop(child),
    async signIn(context) {
      const p = await context.newPage();
      await p.goto(`${url}/admin/login`); await p.locator("input[type=email]").fill("owner@example.com"); await p.locator("input[type=password]").fill("correct horse"); await p.locator("button[type=submit]").click();
      // Its first-run dialogs offer a licence key and registration; both can be put off.
      for (const n of ["Skip", "Remind Later"]) await p.getByRole("button", { name: n }).click({ timeout: 6000 });
      return p;
    },
  };
}

export async function django(port = 8066) {
  const dir = join(HOME, "django"), py = join(dir, "v/bin/python"), site = join(dir, "site"), host = "127.0.0.3", url = `http://${host}:${port}`, log = [];
  if (!existsSync(py)) { mkdirSync(dir, { recursive: true }); execFileSync("python3", ["-m", "venv", join(dir, "v")], quiet); execFileSync(py, ["-m", "pip", "install", "-q", "Django==6.1.4"], quiet); }
  rmSync(site, { recursive: true, force: true }); mkdirSync(site);
  const manage = (...a) => execFileSync(py, ["manage.py", ...a], { cwd: site, ...quiet }).toString().trim();
  execFileSync(py, ["-m", "django", "startproject", "shop", "."], { cwd: site, ...quiet }); manage("startapp", "orders");
  const settings = join(site, "shop/settings.py"); writeFileSync(settings, readFileSync(settings, "utf8").replace("INSTALLED_APPS = [", 'INSTALLED_APPS = [\n    "orders",')); appendFileSync(settings, `\nALLOWED_HOSTS = ["${host}"]\n`);
  writeFileSync(join(site, "orders/models.py"), `from django.db import models


class Supplier(models.Model):
    name = models.CharField(max_length=80)
    city = models.CharField(max_length=80, blank=True)
    status = models.CharField(max_length=10, choices=[("active", "Active"), ("paused", "Paused")], default="active")
    payment_days = models.PositiveIntegerField(default=30)

    def __str__(self):
        return self.name
`);
  writeFileSync(join(site, "orders/admin.py"), `from django.contrib import admin

from .models import Supplier


@admin.register(Supplier)
class SupplierAdmin(admin.ModelAdmin):
    list_display = ["name", "city", "status", "payment_days"]
    search_fields = ["name"]
`);
  manage("makemigrations", "orders"); manage("migrate");
  const shell = (code) => manage("shell", "-v0", "-c", code);
  shell(`from django.contrib.auth.models import User
from orders.models import Supplier
User.objects.create_superuser("ada", "ada@example.test", "correct horse")
for n, c, s, d in [("Alder Freight", "Oslo", "active", 30), ("Birk Paper", "Bergen", "paused", 14), ("Coast Print", "Oslo", "active", 45)]: Supplier.objects.create(name=n, city=c, status=s, payment_days=d)`);
  const child = spawn(py, ["manage.py", "runserver", "--noreload", `${host}:${port}`], { cwd: site }); for (const s of [child.stdout, child.stderr]) s.on("data", (d) => log.push(String(d)));
  await up(`${url}/admin/login/`, child, log);
  return {
    url, close: stop(child), log,
    /** The database, read by Django itself. */
    rows: () => JSON.parse(shell(`import json
from orders.models import Supplier
print(json.dumps(list(Supplier.objects.order_by("id").values())))`)),
    async signIn(context) { const p = await context.newPage(); await p.goto(`${url}/admin/`); await p.fill("[name=username]", "ada"); await p.fill("[name=password]", "correct horse"); await p.click("[type=submit]"); await p.getByRole("link", { name: "Suppliers" }).first().waitFor(); return p; },
  };
}
