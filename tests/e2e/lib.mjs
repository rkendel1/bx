/** The real thing, assembled: a production Everywhere, Chromium with the extension as built, and a person in it. */
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);
const playwright = () => { for (const from of [ROOT, "/home/user", "/opt/node-tools"]) try { return createRequire(join(from, "x.js"))("playwright"); } catch { /* next */ } return require("playwright"); };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(what, f, ms = 15_000) { let last; for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) { try { const v = await f(); if (v) return v; } catch (e) { last = e; } } throw new Error(`Timed out: ${what}${last ? ` (${last.message.split("\n")[0]})` : ""}`); }

/** `feltkit start` on the production build, with a state directory of its own. */
export async function instance({ port = 3777, env = {}, dir = mkdtempSync(join(tmpdir(), "everywhere-")) } = {}) {
  let log = "";
  const boot = async () => {
    const child = spawn(process.execPath, [join(ROOT, "node_modules/@feltdb/feltkit/bin/feltkit.js"), "start", "--port", String(port)], { cwd: ROOT, env: { ...process.env, FELTKIT_STATE_DIR: join(dir, "state"), FELTKIT_PUBLIC_URL: `http://localhost:${port}`, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { log += d; });
    child.on("exit", () => { child.gone = true; });
    await until("the server", async () => { if (child.gone) throw new Error(log.slice(-600)); return (await fetch(`http://localhost:${port}/_feltkit/health`)).ok; }, 30_000);
    return child;
  };
  let child = await boot();
  const stop = async () => { if (!child.gone) { child.kill("SIGTERM"); await until("the server to stop", () => child.gone); } };
  return { url: `http://localhost:${port}`, dir, log: () => log, stop, async restart(extra = {}) { await stop(); Object.assign(env, extra); child = await boot(); }, async close() { await stop(); rmSync(dir, { recursive: true, force: true }); } };
}

/** The extension for this instance, built as it ships (`feltkit target:browser-extension --instance`). */
export function extension(url) {
  const out = mkdtempSync(join(tmpdir(), "everywhere-ext-"));
  execFileSync(process.execPath, [join(ROOT, "node_modules/@feltdb/feltkit/bin/feltkit.js"), "target:browser-extension", "--instance", url, "--no-zip", "--out", out], { cwd: ROOT, stdio: "pipe" });
  return out;
}

/** Chrome on a display of its own, so that its real permission prompt can be shown and answered with real keys. */
export async function browser({ extension, display, profile = mkdtempSync(join(tmpdir(), "everywhere-chrome-")), scale = 1 }) {
  const D = `:${display}`, env = { ...process.env, DISPLAY: D }, x = spawn("Xvfb", [D, "-screen", "0", "1500x1000x24", "-nolisten", "tcp"], { stdio: "ignore" });
  await sleep(600);
  const wm = spawn("openbox", [], { stdio: "ignore", env });
  const context = await playwright().chromium.launchPersistentContext(profile, { channel: "chromium", headless: false, env, viewport: null, args: ["--window-size=1100,900", `--force-device-scale-factor=${scale}`, `--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--no-proxy-server"] });
  context.setDefaultTimeout(8000);
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent("serviceworker"), id = new URL(worker.url()).host, errors = [];
  context.on("weberror", (e) => errors.push(String(e.error())));
  return {
    context, id, errors, profile, worker,
    /** The panel's page, in a window beside the application's. */
    async panel() {
      const opened = context.waitForEvent("page");
      await worker.evaluate(() => chrome.windows.create({ url: "sidepanel.html", type: "normal", width: 440, height: 900, left: 1040 }));
      const p = await opened; await p.waitForLoadState();
      await p.evaluate(async () => chrome.windows.update((await chrome.windows.getCurrent()).id, { width: 500, height: 900, left: 980, top: 10 }));
      return p;
    },
    /** Presses a button of the panel that makes Chrome ask, and answers Chrome: Allow (or Escape). */
    async decide(panel, press, yes = true) {
      await panel.bringToFront(); await press(); await sleep(900);
      for (const k of yes ? ["Tab", "Return"] : ["Escape"]) { execFileSync("xdotool", ["key", k], { env }); await sleep(250); }
      await sleep(500);
    },
    async close({ keep = false } = {}) { await context.close(); wm.kill(); x.kill(); if (!keep) rmSync(profile, { recursive: true, force: true }); },
  };
}

/** Signs up and names a workspace, in the panel. */
export async function join_(panel, name, workspace) {
  await panel.getByRole("tab", { name: "Create account" }).or(panel.getByRole("button", { name: "Create account" })).first().click();
  await panel.getByLabel("Name").fill(name); await panel.getByLabel("E-mail").fill(`${name.toLowerCase()}@example.test`); await panel.getByLabel("Password", { exact: false }).first().fill("a long test passphrase");
  await panel.locator("form button.fk-block, form button[type=submit], form button:not([type])").last().click();
  if (workspace) { await panel.getByRole("heading", { name: "Name your workspace" }).waitFor(); await panel.locator("form input").fill(workspace); await panel.locator("form button").last().click(); await panel.getByRole("tab", { name: "This app" }).waitFor(); }
}

/** The panel's own session, to read the workspace's records: what is stored, not what is shown. */
export async function records(b, url) {
  const { createClient } = await import("@feltdb/feltkit/client");
  const stored = await b.worker.evaluate(() => chrome.storage.local.get(null)), token = Object.values(stored).find((v) => typeof v === "string" && v.startsWith("fks_"));
  const c = createClient({ url, session: "bearer", tokens: { get: () => token, set() {} } });
  const q = (name, args = {}) => c.query({ name }, args);
  return { client: c, token, q, app: async (origin) => { const id = await q("catalog:byOrigin", { origin }); return id ? q("catalog:application", { id }) : null; } };
}

/** Signs in to one of the controlled targets, as a person would. */
export async function signInToOffice(context, target, user = "ada") {
  const p = await context.newPage();
  await p.goto(target.url); await p.getByLabel("User").fill(user); await p.getByLabel("Password").fill("correct horse"); await p.getByRole("button", { name: "Sign in" }).click();
  await p.locator("#list").waitFor();
  return p;
}
