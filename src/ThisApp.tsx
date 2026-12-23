import { useState } from "react";
import { useMutation, useQuery } from "@feltdb/feltkit/react";
import { Alert, Button, EmptyState, Loading, TextField } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import type { Tab } from "./App";
import { bridge, type Site } from "./browser";
import type { Collected } from "../shared/protocol";
import { Problem, Result, RunStatus, useAct, when } from "./ui";

export function ThisApp({ site, page, app, runs, canOperate, go }: { site: Site | null; page: Collected | null; app: any; runs: any[]; canOperate: boolean; go: (t: Tab) => void }) {
  if (bridge && !app && (!site || !site.allowed)) return <Allow site={site} />;
  if (!app) return bridge ? <Loading what="this application" /> : <EmptyState title="No application chosen" body="Install the browser extension and open an application, or choose one that is already known." action={<Button label="Open the Library" size="sm" onClick={() => go("library")} />} />;
  const mine = runs.filter((r) => r.applicationId === app.id && r.status !== "awaiting_approval").slice(0, 6), available = app.operations.filter((o: any) => o.stage === "AVAILABLE").length, waiting = app.operations.filter((o: any) => o.stage === "CANDIDATE").length;
  return (
    <div className="stack">
      <Ask app={app} page={page} site={site} canOperate={canOperate} />
      <section className="stack">
        <div className="row between"><h2>What we know</h2><Button label="See everything" size="sm" variant="ghost" onClick={() => go("can")} /></div>
        <p>{app.entities.length ? <>It works with {names(app.entities.map((e: any) => e.name))}. </> : "Move around the application and it will be learned as you go. "}
          {available ? `${available === 1 ? "One thing it does is" : `${available} things it does are`} available here.` : waiting ? `${waiting === 1 ? "One thing it does was" : `${waiting} things it does were`} seen; check one to use it.` : ""}</p>
      </section>
      {mine.length > 0 && <section className="stack"><h2>Recent</h2><ul className="list">{mine.map((r) => <Run key={r.id} run={r} />)}</ul></section>}
    </div>
  );
}

const names = (l: string[]) => { const s = l.slice(0, 6).map((n) => n.replace(/-/g, " ")); return s.length > 1 ? `${s.slice(0, -1).join(", ")} and ${l.length > 6 ? `${l.length - 5} more` : s.at(-1)}` : s[0]; };

export function Run({ run: r }: { run: any }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="pick">
      <button aria-expanded={open} onClick={() => setOpen(!open)}><span className="row between"><span className="grow">{r.title}{r.purpose === "validate" ? " (check)" : ""}</span><RunStatus of={r.status} /><span className="muted small">{when(r.createdAt)}</span></span></button>
      {open && <div className="stack" style={{ padding: "0 var(--stack-space-3) var(--stack-space-3)" }}>
        {r.error && <Alert tone={r.status === "unknown" ? "attention" : "critical"}>{r.error}</Alert>}
        {r.effect === "write" && r.status === "succeeded" && <p className="small">{r.verified ? "Reading it back showed the change." : "The application accepted it. Reading it back could not confirm it."}</p>}
        {r.output ? <Result value={r.output} label={r.title} /> : r.status === "succeeded" && <p className="muted small">The result is no longer kept.</p>}
      </div>}
    </li>
  );
}

function Allow({ site }: { site: Site | null }) {
  const a = useAct(), [address, setAddress] = useState(""), host = site ? new URL(site.origin).host : null;
  const allow = () => a.act(async () => {
    const origin = site?.origin ?? new URL(/^https?:/.test(address) ? address : `https://${address}`).origin;
    if (!(await bridge!.allow(origin))) throw new Error("The browser did not give access.");
    await bridge!.syncObserver();
  });
  return (
    <div className="stack">
      <h2>{host ? `Work with ${host}?` : "Which application?"}</h2>
      <p>To understand an application, this panel reads its pages’ structure and the requests they make, while the panel is open. It records names and types, not your data, and never passwords, cookies or tokens. Your browser asks you to confirm, and you can take it back under Trust.</p>
      {!site && <TextField id="address" name="address" label="Its address" placeholder="crm.example.com" value={address} onChange={setAddress} hint="Or click the Everywhere button in the toolbar while the application is open." />}
      <Problem error={a.error} />
      <div><Button label={host ? `Allow ${host}` : "Allow"} variant="primary" busy={a.busy} disabled={!site && !address.trim()} onClick={() => void allow()} /></div>
    </div>
  );
}

/** From the workspace's own records, beside the model's words. */
const did = ({ reads, changes }: { reads: number; changes: string[] }) => {
  const read = reads ? `It read ${reads === 1 ? "once" : `${reads} times`}.` : "It read no records.";
  if (!changes.length) return `${read} It proposed no change.`;
  const done = changes.filter((x) => x === "succeeded").length, open = changes.filter((x) => x === "awaiting_approval").length;
  return `${read} It proposed ${changes.length} change${changes.length === 1 ? "" : "s"}: ${done} done${open ? `, ${open} waiting for you` : ""}.`;
};

function Ask({ app, page, site, canOperate }: { app: any; page: Collected | null; site: Site | null; canOperate: boolean }) {
  const [text, setText] = useState(""), [share, setShare] = useState(true), a = useAct();
  const send = useMutation(api.asks.ask), close = useMutation(api.asks.close), asks = useQuery(api.asks.list) ?? [], connection = useQuery(api.asks.connection);
  if (connection === undefined) return null;
  if (!connection) return <section className="stack"><h2>Ask Org EVE</h2><p className="muted">This workspace is not connected to Org EVE yet. Everything else here works without it.</p></section>;
  const mine = asks.filter((q) => q.applicationId === app.id).slice(0, 3).reverse(), open = mine.find((q) => q.status === "waiting" || q.status === "working");
  const submit = () => a.act(async () => {
    // The page's text goes only with a question, and only when the person leaves this on.
    const seen = share && page && site ? await bridge!.read(site.tab).catch(() => null) : null;
    await send({ text, applicationId: app.id, shared: share && page ? { path: page.batch.page.path, title: page.title, record: page.record, ...(seen ? { text: seen.text, tables: seen.tables } : {}) } : null });
    setText("");
  });
  return (
    <section className="stack">
      {mine.map((q) => (
        <div key={q.id} className="stack tight">
          <p className="said">{q.text}</p>
          {q.activity.length > 0 && <details open={q.status === "working"}><summary className="small">{q.activity.length} step{q.activity.length === 1 ? "" : "s"}</summary><ul className="small muted">{q.activity.map((x, i) => <li key={i}>{x.text}</li>)}</ul></details>}
          {q.answer ? <p className="answer" role={q.status === "failed" ? "alert" : undefined}>{q.answer.split(/\*\*(.+?)\*\*/).map((x, i) => (i % 2 ? <strong key={i}>{x}</strong> : x))}</p> : <div className="row"><Loading what="Org EVE’s answer" /><Button label="Stop" size="sm" variant="ghost" onClick={() => void a.act(() => close({ id: q.id }))} /></div>}
          {q.answer && <p className="small muted">{did(q)}</p>}
        </div>
      ))}
      <form className="stack tight" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <TextField id="ask" name="ask" label={`Ask Org EVE about ${app.name}`} multiline rows={2} value={text} onChange={setText} disabled={!canOperate} />
        <div className="row between">
          {page ? <label className="row small"><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /> Share what this page shows</label> : <span />}
          <Button label="Ask" type="submit" variant="primary" size="sm" busy={a.busy} disabled={!text.trim() || Boolean(open) || !canOperate} />
        </div>
        <Problem error={a.error} />
      </form>
    </section>
  );
}
