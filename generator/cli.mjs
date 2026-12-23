#!/usr/bin/env node
/**
 * everywhere generate <blueprint.json> [--out DIR] [--update]
 * Turns a blueprint (Library → Apps made from this → Download) into a FeltKit project of its own. No network, no model.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url)), ROOT = resolve(HERE, "..");
const sha = (t) => createHash("sha256").update(t).digest("hex");
const KEPT = "feltkit/custom.ts";

function check(b) {
  if (b?.format !== "everywhere-blueprint/1") throw new Error("That is not an everywhere-blueprint/1 file.");
  if (!/^[a-z][a-z0-9-]{0,29}$/.test(b.name ?? "") || typeof b.title !== "string" || !Array.isArray(b.sources) || !b.sources.length || !Array.isArray(b.operations) || !b.operations.length || !Array.isArray(b.workflows)) throw new Error("The blueprint is incomplete.");
  for (const s of b.sources) if (!/^[a-z][a-z0-9-]*$/.test(s.slug) || !/^https?:$/.test(new URL(s.api).protocol)) throw new Error(`The source “${s.slug}” is not valid.`);
  if (new Set(b.sources.map((s) => s.slug.replace(/-/g, ""))).size !== b.sources.length) throw new Error("Two applications have the same name. Rename one in Everywhere.");
  for (const o of b.operations) {
    if (o.mechanism?.kind !== "http") throw new Error(`“${o.title}” has no API behind it, so it cannot run in a deployed application.`);
    if (!/^[a-z0-9.-]+$/i.test(o.id) || !/^(GET|POST|PUT|PATCH|DELETE)$/.test(o.mechanism.method) || !o.mechanism.path.startsWith("/") || !b.sources.some((s) => s.slug === o.source)) throw new Error(`The operation “${o.id}” is not valid.`);
  }
}

const schema = (x, optional) => {
  const t = { string: "s.string()", integer: "s.number()", number: "s.number()", boolean: "s.boolean()", object: "s.record(s.unknown())", array: "s.array(s.unknown())" }[x.type] ?? "s.unknown()";
  return optional ? `s.optional(${t})` : t;
};

/** Every file of the project, as text. */
export function files(b) {
  check(b);
  const q = JSON.stringify, out = new Map(), title = b.title.replace(/[<>{}"`\\$]/g, ""), names = b.sources.map((s) => s.name.replace(/[<>{}"`\\$]/g, "")).join(" and ");
  const env = (s) => `${s.slug.toUpperCase().replace(/-/g, "_")}_URL`, secret = (s) => `FELTKIT_CREDENTIAL_${s.slug.toUpperCase().replace(/-/g, "_")}`;
  const integration = (s) => s.slug.replace(/[^a-z0-9]/g, ""), operation = (o) => o.id.slice(o.source.length + 1).toLowerCase().replace(/[^a-z0-9]/g, ""), invoke = (o) => `${integration({ slug: o.source })}.${operation(o)}`;
  const fill = (t) => t.replaceAll("{{title}}", title).replaceAll("{{name}}", b.name).replaceAll("{{sources}}", names).replaceAll("{{sourceTable}}", ["| Application | Address | Credential |", "|---|---|---|", ...b.sources.map((s) => `| ${s.name.replace(/\|/g, "")} | \`${env(s)}\` (default ${s.api}) | \`${secret(s)}\`, sent as \`Authorization: Bearer …\` |`)].join("\n"));
  const walk = (dir) => readdirSync(dir).flatMap((f) => { const p = join(dir, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  for (const p of walk(join(HERE, "template"))) out.set(relative(join(HERE, "template"), p).replaceAll("\\", "/").replace(/^gitignore$/, ".gitignore"), fill(readFileSync(p, "utf8")));
  for (const f of ["shared/workflow.ts", "shared/discovery/shape.ts", "shared/discovery/types.ts", "shared/discovery/redact.ts"]) out.set(f, readFileSync(join(ROOT, f), "utf8"));
  out.set("src/ui.tsx", readFileSync(join(ROOT, "src/ui.tsx"), "utf8"));

  const ops = b.operations.map((o) => ({ id: o.id, source: o.source, invoke: invoke(o), title: o.title, effect: o.effect, method: o.mechanism.method, path: o.mechanism.path, pathParams: o.mechanism.pathParams, ...(o.mechanism.itemsAt ? { itemsAt: o.mechanism.itemsAt } : {}), input: o.input, output: o.output, limitations: o.limitations, evidence: o.evidence }));
  out.set("feltkit/blueprint.ts", `/** What this application may do, and how each part was checked. Generated: change it by generating again. */
import type { Shape } from "../shared/discovery/types.js";
import type { Definition } from "../shared/workflow.js";

export interface Operation { id: string; source: string; invoke: string; title: string; effect: "read" | "write"; method: string; path: string; pathParams: string[]; itemsAt?: string; input: Shape; output: Shape; limitations: string[]; evidence: Array<{ kind: string; summary: string; at: number }> }

export const blueprint: { sources: Array<{ slug: string; name: string; api: string }>; operations: Operation[]; workflows: Array<{ id: string; name: string; description: string; definition: Definition }> } = ${JSON.stringify({ sources: b.sources.map(({ slug, name, api }) => ({ slug, name, api })), operations: ops, workflows: b.workflows.map(({ id, name, description, definition }) => ({ id, name, description, definition })) }, null, 2)};
`);
  out.set("feltkit/sources.ts", `/**
 * The applications this one works with, as FeltKit integrations. Each is a network destination the deployment grants, with a
 * credential it holds; neither is in this code. Only feltkit/work.ts can call them (expose: false), so a change always
 * goes through approval. Generated: change it by generating again.
 */
import { s } from "@feltdb/feltkit";
import { app } from "./app.js";
${b.sources.map((x) => `
export const ${integration(x)} = app.integration(${q(integration(x))}, {
  description: ${q(x.name)},
  baseUrl: { env: ${q(env(x))}, default: ${q(x.api)} },
  credential: ${q(`credential-ref:${x.slug}`)},
  timeoutMs: 15000,
  expose: false,
  operations: {
${b.operations.filter((o) => o.source === x.slug).map((o) => `    ${operation(o)}: { method: ${q(o.mechanism.method)}, path: ${q(o.mechanism.path)}, description: ${q(o.title)}, input: { ${Object.entries(o.input.properties ?? {}).map(([k, v]) => `${q(k)}: ${schema(v, !(o.input.required ?? []).includes(k))}`).join(", ")} }, output: s.unknown(), effect: ${q(o.effect === "write" ? "consequential" : "observation")}, access: ${q(o.effect === "write" ? "work.approve" : "work.run")} },`).join("\n")}
  },
});`).join("\n")}
`);
  const own = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")), pick = (from, keys) => Object.fromEntries(keys.map((k) => [k, from[k]]));
  out.set("package.json", `${JSON.stringify({ name: b.name, private: true, version: `0.${b.version}.0`, type: "module", engines: own.engines, scripts: { dev: "feltkit dev", build: "feltkit build", start: "feltkit start", test: "node --import tsx --test tests/*.test.ts", typecheck: "tsc --noEmit", "build:appboundry": "feltkit build --target appboundry --accounts operator-sessions", "deploy:appboundry": "feltkit deploy --target appboundry --accounts operator-sessions" }, dependencies: own.dependencies, devDependencies: pick(own.devDependencies, ["@types/node", "@types/react", "@types/react-dom", "@vitejs/plugin-react", "tsx", "typescript", "vite"]) }, null, 2)}\n`);
  const ts = JSON.parse(readFileSync(join(ROOT, "tsconfig.json"), "utf8")); out.set("tsconfig.json", `${JSON.stringify({ ...ts, include: ["src", "feltkit", "shared", "tests", "vite.config.ts"], exclude: ["node_modules"] }, null, 2)}\n`);
  return out;
}

export function generate(b, dir, { update = false } = {}) {
  const at = join(dir, "provenance.json"), had = existsSync(at) ? JSON.parse(readFileSync(at, "utf8")) : null;
  if (had && !update) throw new Error(`${dir} already holds a generated application. Use --update.`);
  if (!had && existsSync(dir) && readdirSync(dir).length) throw new Error(`${dir} is not empty.`);
  if (had && had.blueprint.name !== b.name) throw new Error(`${dir} was generated from “${had.blueprint.name}”, not “${b.name}”.`);
  const made = files(b), report = { written: [], kept: [], beside: [] };
  for (const [f, text] of made) {
    const p = join(dir, f), now = existsSync(p) ? readFileSync(p, "utf8") : null;
    if (now !== null && f === KEPT) { report.kept.push(f); continue; }
    if (now !== null && now !== text && sha(now) !== had?.files[f]) { writeFileSync(`${p}.generated`, text); report.beside.push(f); continue; }
    if (now === text) continue;
    mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); report.written.push(f);
  }
  writeFileSync(at, `${JSON.stringify({ generator: "feltkit-everywhere", blueprint: { name: b.name, title: b.title, version: b.version, sha256: sha(JSON.stringify(b)) }, sources: b.sources, operations: b.operations.map((o) => ({ id: o.id, version: o.version, validatedAt: o.validatedAt, evidence: o.evidence })), files: Object.fromEntries([...made].map(([f, t]) => [f, sha(t)])) }, null, 2)}\n`);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [what, file, ...rest] = process.argv.slice(2), out = rest.indexOf("--out");
  if (what !== "generate" || !file) { console.error("everywhere generate <blueprint.json> [--out DIR] [--update]"); process.exit(1); }
  try {
    const b = JSON.parse(readFileSync(file, "utf8")), dir = resolve(out >= 0 ? rest[out + 1] : b.name), r = generate(b, dir, { update: rest.includes("--update") });
    console.log(`${b.title} (version ${b.version}) in ${dir}: ${r.written.length} files written.`);
    for (const f of r.beside) console.log(`  You changed ${f}: the new version is in ${f}.generated.`);
    console.log("Next: npm install, then npm run dev. README.md says which addresses and credentials it needs.");
  } catch (e) { console.error(e.message); process.exit(1); }
}
