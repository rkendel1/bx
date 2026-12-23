/**
 * From a blueprint made in the panel to an application running on AppBoundry, with no browser, no extension and no
 * Everywhere: generated, built by FeltKit's CLI, deployed through AppBoundry's portal and agent, granted its two
 * destinations, and used.
 *   APPBOUNDRY_REPO=/path/to/appboundry FELTKIT_REPO=/path/to/feltkit npm run test:e2e -- appboundry
 * Real: the blueprint (from the controlled run), the generator, the build, the portal, the agent's reconciler, the runtime
 * process, the guest engine, TLS. Stand-ins, both AppBoundry's own test fixtures: a process in place of the Docker
 * container, and DNS. The two applications are tests/e2e/targets/office.mjs, behind TLS.
 */
import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chmod, chown, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:https";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
// @ts-expect-error A plain script.
import { generate } from "../../generator/cli.mjs";
// @ts-expect-error A plain script.
import { start } from "./targets/office.mjs";

const { chromium } = createRequire(import.meta.url)("playwright");
const ROOT = resolve(import.meta.dirname, "../.."), REPO = process.env["APPBOUNDRY_REPO"] ?? "", FELTKIT = process.env["FELTKIT_REPO"] ?? "", SHOTS = process.env["EVIDENCE_DIR"] ?? `${ROOT}/tests/e2e/.out`;
const blueprint = process.env["BLUEPRINT"] ?? `${SHOTS}/credit-limits.blueprint.json`, AGENT = join(REPO, "packages/appboundry-agent"), CLI = join(FELTKIT, "packages/sdk/dist/cli/entry.js");
const skip = !REPO || !FELTKIT ? "APPBOUNDRY_REPO and FELTKIT_REPO are not set" : !existsSync(blueprint) ? "run the controlled test first: it makes the blueprint" : false;
const ADDRESS = "10.77.0.2", RUN_AS = { uid: 996, gid: 986 }, NAME = "credit-limits", HOSTS = { crm: "crm.test.example", ledger: "ledger.test.example" };

let work = "", project = "", alias = false, port = 0, tls: Server, crm: any, ledger: any, portal: any, driver: any, reconciler: any, config: any, session = "", artifactId = "";
const roots: string[] = [], load = (f: string) => import(join(AGENT, f));
async function until<T>(what: string, check: () => Promise<T | undefined | false>, ms = 60_000): Promise<T> { for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 300))) { await reconciler.runOnce(); const v = await check(); if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what}`); } }
const feltkit = (args: string[], env: Record<string, string> = {}) => new Promise<{ code: number; stdout: string; out: string }>((done) => execFile(process.execPath, [CLI, ...args], { cwd: project, timeout: 300_000, env: { PATH: process.env["PATH"] ?? "", HOME: process.env["HOME"] ?? "/tmp", NO_COLOR: "1", ...env } }, (e, stdout, stderr) => done({ code: e ? 1 : 0, stdout, out: `${stdout}${stderr}` })));
const container = () => `${config.containerPrefix}${NAME}`;
async function api(kind: "action" | "query", name: string, args: object = {}, as = session) {
  const r = await fetch(`http://127.0.0.1:${driver.procs.get(container())!.info.hostPort}/api/${kind}/work:${name}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${as}` }, body: JSON.stringify({ args }) }), b: any = await r.json();
  return { status: r.status, value: b.value, code: b.error?.code ?? b.code, message: b.error?.message ?? b.message };
}
const signIn = (id: string, role: string) => { driver.admin(container(), ["admin", "users", "add", id, "--role", role, "--state", "/data/state"]); return JSON.parse(driver.admin(container(), ["admin", "sessions", "issue", "--user", id, "--json", "--state", "/data/state"])).token as string; };
const run = async (id: string) => ((await api("query", "list")).value as any[]).find((r) => r.id === id);
const grant = (destination: string, host: string, ref: string) => portal.call(`/api/applications/${NAME}/network-grants`, { method: "POST", asOwner: true, body: { artifactId, destination, origin: `https://${host}:${port}`, credentialRef: ref, privateNetwork: true, reason: "end-to-end test" } });

before(async () => {
  if (skip) return;
  [crm, ledger] = await Promise.all([start("crm", 0, { token: "crm-token-for-this-app-only-000000000001" }), start("ledger", 0, { token: "ledger-token-for-this-app-only-00000000002" })]);
  crm.rows.get("c2").credit_limit = 1200; ledger.rows.get("l2").limit = 1500;
  work = await mkdtemp("/var/tmp/everywhere-e2e-"); await chmod(work, 0o755);
  const ca = join(work, "ca"), ssl = (...a: string[]) => execFileSync("openssl", a, { stdio: "ignore" }); await mkdir(ca); await chmod(ca, 0o755);
  ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", `${ca}/ca.key`, "-out", `${ca}/ca.pem`, "-days", "1", "-subj", "/CN=everywhere e2e CA"); ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${ca}/leaf.key`, "-out", `${ca}/leaf.csr`, "-subj", `/CN=${HOSTS.crm}`);
  await writeFile(`${ca}/ext`, `subjectAltName=DNS:${HOSTS.crm},DNS:${HOSTS.ledger}\n`); ssl("x509", "-req", "-in", `${ca}/leaf.csr`, "-CA", `${ca}/ca.pem`, "-CAkey", `${ca}/ca.key`, "-CAcreateserial", "-out", `${ca}/leaf.pem`, "-days", "1", "-extfile", `${ca}/ext`); await chmod(`${ca}/ca.pem`, 0o644);
  if (!spawnSync("ip", ["-4", "addr", "show", "dev", "lo"], { encoding: "utf8" }).stdout.includes(ADDRESS)) { execFileSync("ip", ["addr", "add", `${ADDRESS}/32`, "dev", "lo"]); alias = true; }
  tls = createServer({ key: await readFile(`${ca}/leaf.key`), cert: await readFile(`${ca}/leaf.pem`) }, (q, s) => { const to = new URL(q.headers.host?.startsWith(HOSTS.crm) ? crm.url : ledger.url); q.pipe(request({ host: to.hostname, port: to.port, path: q.url, method: q.method, headers: q.headers }, (a) => { s.writeHead(a.statusCode!, a.headers); a.pipe(s); })); });
  await new Promise<void>((r) => tls.listen(0, ADDRESS, r)); port = (tls.address() as { port: number }).port;

  const [{ PortalHarness }, process_, { makeConfig }, { PortalClient }, { Reconciler }, { StateStore }, { acquireArtifact }, { httpProber }] = await Promise.all([load("test/portal-harness.ts"), load("test/process-driver.ts"), load("test/support.ts"), load("src/portal-client.ts"), load("src/reconciler.ts"), load("src/state.ts"), load("src/acquire.ts"), load("src/health.ts")]);
  assert.equal(process_.processDriverAvailable() ?? null, null);
  const bin = join(work, "bin"); await mkdir(bin); await chmod(bin, 0o755); await writeFile(join(bin, "appboundry"), `#!/bin/sh\nexec ${process.execPath} --import ${process_.DNS_STANDIN} ${process_.CLI} "$@"\n`, { mode: 0o755 });
  for (const r of ["/app", "/data"]) if (!existsSync(r)) roots.push(r);
  driver = new process_.ProcessDriver({ NODE_EXTRA_CA_CERTS: `${ca}/ca.pem`, APPBOUNDRY_TEST_DNS: JSON.stringify({ [HOSTS.crm]: ADDRESS, [HOSTS.ledger]: ADDRESS }) }, bin);
  portal = new PortalHarness(); await portal.start();
  const token = await portal.registerHost("everywhere-host");
  config = await makeConfig({ hostId: "everywhere-host", token, portalUrl: portal.base, portRange: [36300, 36340], runAs: RUN_AS, healthTimeoutMs: 3000, maxMemoryMb: 512 }); config = { ...config, secretsDir: join(config.root, "secrets") }; await chmod(config.root, 0o755);
  const client = new PortalClient(portal.base, "everywhere-host", token);
  reconciler = new Reconciler({ config, portal: client, driver, probe: httpProber(3000), store: new StateStore(config.stateDir), log: () => {}, canBind: async () => true, acquire: (i: unknown) => acquireArtifact(i, client, config) });
}, { timeout: 120_000 });
after(async () => {
  if (skip) return;
  await driver?.disposeAll(); await portal?.dispose(); tls?.closeAllConnections(); await new Promise((r) => (tls ? tls.close(r) : r(0))); await Promise.all([crm?.close(), ledger?.close()]);
  if (alias) spawnSync("ip", ["addr", "del", `${ADDRESS}/32`, "dev", "lo"]);
  for (const r of [...roots, work, config?.root]) if (r) await rm(r, { recursive: true, force: true });
});

test("the blueprint becomes a project of its own, and an artifact that declares exactly its two applications", { skip }, async () => {
  project = join(work, "app"); generate(JSON.parse(readFileSync(blueprint, "utf8")), project); await symlink(join(ROOT, "node_modules"), join(project, "node_modules"));
  const built = await feltkit(["build", "--target", "appboundry", "--accounts", "operator-sessions", "--out", join(project, "out")]); assert.equal(built.code, 0, built.out);
  const m = JSON.parse(readFileSync(join(project, "out", `${NAME}.app/manifest.json`), "utf8"));
  assert.deepEqual(m.network.destinations.map((d: any) => d.name).sort(), ["northwindcrm", "plainledger"]); assert.equal(m.permissions.network, "declared");
});

test("AppBoundry deploys it once its owner approves the artifact", { skip }, async () => {
  const issued = await portal.owned("/api/deploy-tokens", { method: "POST", body: { name: "everywhere-e2e", scope: { kind: "application", applicationId: NAME, owner: "platform" } } }); assert.equal(issued.status, 201, JSON.stringify(issued.body));
  const env = { APPBOUNDRY_URL: portal.base, APPBOUNDRY_TOKEN: issued.body.token }, refused = await feltkit(["deploy", "--target", "appboundry", "--accounts", "operator-sessions", "--json"], env); assert.match(refused.out, /will not run this build until it is approved|ARTIFACT_NOT_APPROVED/);
  const { sha } = await load("test/support.ts"), stored = sha(await readFile(join(project, `.feltkit/appboundry/${NAME}.app/manifest.json`)));
  const trusted = await portal.call(`/api/applications/${NAME}/artifacts/${stored}/trust`, { method: "POST", asOwner: true, body: { reason: "end-to-end test" } }); assert.ok(trusted.status < 300, JSON.stringify(trusted.body));
  let on = true; const agent = (async () => { while (on) { await reconciler.runOnce().catch(() => undefined); await new Promise((r) => setTimeout(r, 400)); } })();
  const deployed = await feltkit(["deploy", "--target", "appboundry", "--accounts", "operator-sessions", "--json"], env); on = false; await agent; assert.equal(deployed.code, 0, deployed.out.slice(-1800));
  const r = JSON.parse(deployed.stdout.slice(deployed.stdout.indexOf("{"))); assert.equal(r.outcome, "running"); artifactId = r.artifactId; session = signIn("ada", "approver");
});

test("without a grant nothing is sent, and the run says what is missing", { skip }, async () => {
  const r = await api("action", "start", { workflow: "match-credit-limits", input: {} }), x = await run(r.value);
  assert.equal(x.status, "failed", JSON.stringify(r)); assert.match(x.error, /northwindcrm/i); assert.deepEqual(crm.state.log, []);
});

test("granted, it finds the difference, waits for approval, corrects it and reads it back", { skip }, async () => {
  const dir = join(config.secretsDir, "_network", NAME); await mkdir(dir, { recursive: true }); await chown(dir, RUN_AS.uid, RUN_AS.gid); await chmod(dir, 0o750);
  for (const [ref, t] of [["crm-key", crm.token], ["ledger-key", ledger.token]]) { await writeFile(join(dir, ref), t, { mode: 0o400 }); await chown(join(dir, ref), RUN_AS.uid, RUN_AS.gid); }
  for (const g of [await grant("northwindcrm", HOSTS.crm, "crm-key"), await grant("plainledger", HOSTS.ledger, "ledger-key")]) assert.equal(g.status, 201, JSON.stringify(g.body));
  await until("the grants", async () => { const d = (await portal.owned(`/api/applications/${NAME}/network-grants`)).body.deployments?.[0]; return d?.inForce && d; });
  const started = await api("action", "start", { workflow: "match-credit-limits", input: {} }), waiting = await run(started.value);
  assert.equal(waiting.status, "awaiting_approval", JSON.stringify(waiting)); assert.deepEqual(waiting.items.map((i: any) => i.input), [{ id: "l2", limit: 1200 }]); assert.deepEqual(ledger.state.log, []); assert.equal(ledger.rows.get("l2").limit, 1500);
  const operator = signIn("olga", "operator"); assert.equal((await api("action", "approve", { id: started.value }, operator)).status, 403, "starting is not approving"); assert.equal(ledger.rows.get("l2").limit, 1500);
  const approved = await api("action", "approve", { id: started.value }), done = await run(started.value);
  assert.equal(done.status, "succeeded", JSON.stringify([approved, done])); assert.equal(ledger.rows.get("l2").limit, 1200); assert.equal(ledger.state.log.length, 1);
  const step = done.definition.steps.at(-1).id; assert.equal(done.results[step][0].verified, true); assert.ok(!JSON.stringify(done).includes(ledger.token));
  const again = await run((await api("action", "start", { workflow: "match-credit-limits", input: {} })).value); assert.equal(again.status, "succeeded"); assert.equal(ledger.state.log.length, 1, "nothing differs any more");
  mkdirSync(SHOTS, { recursive: true }); writeFileSync(`${SHOTS}/appboundry-run.json`, JSON.stringify({ artifactId, waiting, done }, null, 2));
});

test("a person does the same in the deployed application's own page, with the session its operator issued", { skip }, async () => {
  ledger.rows.get("l3").limit = 5; const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 900 }, deviceScaleFactor: 2 }); page.setDefaultTimeout(10_000); const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${driver.procs.get(container())!.info.hostPort}/`); await page.getByText("I was given a session").click(); await page.getByLabel("Session").fill(session); await page.getByRole("button", { name: "Continue" }).click();
    await page.getByRole("button", { name: "Start" }).first().click(); await page.getByRole("button", { name: "Approve" }).waitFor(); assert.match(await page.getByRole("list", { name: "What will be sent" }).innerText(), /l3[\s\S]*limit: 5 → 800/); assert.equal(ledger.rows.get("l3").limit, 5); await page.screenshot({ path: `${SHOTS}/deployed-approve.png`, fullPage: true });
    await page.getByRole("button", { name: "Approve" }).click(); await page.getByRole("list", { name: "Runs" }).getByRole("button").first().click(); await page.getByText("read back, and it shows this").first().waitFor(); assert.equal(ledger.rows.get("l3").limit, 800); await page.screenshot({ path: `${SHOTS}/deployed-done.png`, fullPage: true }); assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});

test("a lost answer is unknown and not repeated; a changed API stops the run", { skip }, async () => {
  ledger.rows.get("l2").limit = 9; ledger.state.log.length = 0; const s = await api("action", "start", { workflow: "match-credit-limits", input: {} }); ledger.state.fail = "drop";
  await api("action", "approve", { id: s.value }); assert.equal((await run(s.value)).status, "unknown"); assert.equal(ledger.state.log.length, 1); assert.equal((await api("action", "approve", { id: s.value })).status >= 400, true); assert.equal(ledger.state.log.length, 1);
  crm.state.rename = { credit_limit: "creditLimit" }; const c = await run((await api("action", "start", { workflow: "match-credit-limits", input: {} })).value); assert.equal(c.status, "failed"); assert.match(c.error, /answers differently/); crm.state.rename = {};
});

test("revoking a grant stops it at once", { skip }, async () => {
  const view = async () => (await portal.owned(`/api/applications/${NAME}/network-grants`)).body.deployments[0], was = (await view()).granted.revision;
  assert.equal((await portal.call(`/api/applications/${NAME}/network-grants/plainledger/revoke`, { method: "POST", asOwner: true, body: { artifactId, reason: "end" } })).status, 200);
  await until("the revocation", async () => { const d = await view(); return d.inForce && d.granted.revision !== was; });
  assert.match((await run((await api("action", "start", { workflow: "match-credit-limits", input: {} })).value)).error, /plainledger/i);
});
