/** The end-to-end tests, one after another (they share a display and a build): `npm run test:e2e`, or `npm run test:e2e -- directus eve`. */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
const all = ["controlled", "directus", "django", "eve", "appboundry"], chosen = process.argv.slice(2), here = import.meta.dirname, files = readdirSync(here);
const unknown = chosen.filter((x) => !all.includes(x)); if (unknown.length) { console.error(`No such test: ${unknown.join(", ")}. There are: ${all.join(", ")}.`); process.exit(1); }
let failed = 0;
for (const name of chosen.length ? chosen : all) failed |= spawnSync(process.execPath, ["--import", "tsx", "--test", `${here}/${files.find((f) => f.startsWith(`${name}.test.`))}`], { stdio: "inherit" }).status ?? 1;
process.exit(failed);
