/** What a person does in the panel, for every end-to-end test. */
import { ROOT, until } from "./lib.mjs";

export const SHOTS = process.env.EVIDENCE_DIR ?? `${ROOT}/tests/e2e/.out`;
/** A required field's label ends with its mark. */
export const field = (n) => new RegExp(`^${n}(\\W.*)?$`);

export function drive({ b, panel, r }) {
  const tab = (name) => panel.getByRole("tab", { name }).click();
  const op = async (url, name) => (await r.app(url)).operations.find((o) => o.name === name);
  const open = async (title) => { await tab("What it can do"); await panel.getByRole("button", { name: "All operations" }).click({ timeout: 500 }).catch(() => {}); await panel.getByLabel("Operations", { exact: true }).getByRole("button", { name: title }).click(); };
  const fill = async (fields) => { for (const [k, v] of Object.entries(fields)) { const f = panel.getByLabel(field(k)); if (await f.evaluate((e) => e.tagName === "SELECT")) await f.selectOption(v); else await f.fill(v); } };
  const latest = (status) => until(`a run ${status}`, async () => { const [x] = await r.q("runs:list"); if (x?.status !== status) throw new Error(`${x?.title}: ${x?.status} ${x?.error ?? ""}`); return x; });
  return {
    tab, op, open, fill, latest,
    shot: (n) => panel.screenshot({ path: `${SHOTS}/${n}.png` }),
    async allow(url) { await tab("This app"); await panel.getByLabel("Its address").fill(url); await b.decide(panel, () => panel.getByRole("button", { name: "Allow" }).click()); },
    /** Checks an operation from its page, approves it if it changes data, and makes it available. */
    async checkAndPublish(url, title, name, fields = {}) {
      await open(title); await fill(fields);
      await panel.getByRole("button", { name: "Check it" }).click();
      if ((await op(url, name)).effect === "write") await panel.getByRole("button", { name: "Approve" }).click();
      const run = await latest("succeeded");
      await until(`${name} to be checked`, async () => (await op(url, name)).stage === "VALIDATED");
      await panel.getByRole("button", { name: "Make available" }).click();
      await until(`${name} to be available`, async () => (await op(url, name)).stage === "AVAILABLE");
      return run;
    },
  };
}
