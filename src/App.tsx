import { useCallback, useEffect, useRef, useState } from "react";
import { AcceptInvitation, AuthNotices, CreateTenant, SignIn, useAuth, useMutation, useQuery, useTenant } from "@feltdb/feltkit/react";
import { Loading, StatusIndicator, TabPanel, Tabs } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import { bridge, type Site } from "./browser";
import { perform, type Job } from "./runner";
import { ThisApp } from "./ThisApp";
import { Capabilities } from "./Capabilities";
import { Trust } from "./Trust";
import { Library } from "./Library";
import { Approvals } from "./Approvals";
import { Problem } from "./ui";
import type { Collected } from "../shared/protocol";

export type Tab = "app" | "can" | "trust" | "library";

export function App() {
  const auth = useAuth(), tenant = useTenant();
  if (auth.loading || (auth.user && tenant.loading)) return <main className="signin"><Loading what="your workspace" /></main>;
  if (!auth.user) return <main className="signin"><header className="stack tight"><h1>Everywhere</h1><p className="muted">Understand and operate the web applications you already use. Sign in to your workspace.</p></header><AuthNotices /><SignIn /></main>;
  if (!tenant.current) return <main className="signin"><AcceptInvitation /><CreateTenant title="Name your workspace" /></main>;
  return <Workspace key={tenant.current.id} can={(p) => auth.can(p)} />;
}

/** The application beside the panel, watched while the panel is open and only when the person allowed it. */
function usePage(observe: boolean) {
  const [site, setSite] = useState<Site | null>(null), [page, setPage] = useState<Collected | null>(null), [problem, setProblem] = useState<string | null>(null);
  const send = useMutation(api.discovery.observe), last = useRef(""), busy = useRef(false), beside = useRef<Site | null>(null);
  const look = useCallback(async () => {
    if (!bridge || busy.current || document.visibilityState === "hidden") return;
    busy.current = true;
    try {
      const now = await bridge.current();
      beside.current = now;
      setSite((s) => (JSON.stringify(s) === JSON.stringify(now) ? s : now));
      if (!now?.allowed) { setPage(null); return; }
      const got = await bridge.collect(now.tab).catch(() => null);
      if (!got?.batch) return;
      setPage((p) => (JSON.stringify([p?.batch.page, p?.record, p?.title]) === JSON.stringify([got.batch.page, got.record, got.title]) ? p : got));
      const seen = JSON.stringify(got.batch.page);
      if (observe && (got.batch.requests.length || seen !== last.current)) { await send({ batch: got.batch }); last.current = seen; setProblem(null); }
    } catch (e) { setProblem((e as Error).message); } finally { busy.current = false; }
  }, [observe, send]);
  useEffect(() => {
    if (!bridge) return;
    void bridge.syncObserver();
    void look();
    const timer = setInterval(() => void look(), 1500), stop = bridge.onChange(() => { void bridge!.syncObserver(); void look(); });
    return () => { clearInterval(timer); stop(); };
  }, [look]);
  useEffect(() => bridge?.onLeaving((tab, batch) => {
    if (observe && beside.current?.allowed && beside.current.tab === tab && batch.page.origin === beside.current.origin) void send({ batch }).catch((e: Error) => setProblem(e.message));
  }), [observe, send]);
  return { site, page, problem };
}

/** Performs this person's runs in this browser, one at a time, as the server hands them out. */
function useRunner(runs: Array<{ id: string; status: string }> | undefined) {
  const claim = useMutation(api.runs.claim), settle = useMutation(api.runs.settle), working = useRef(false), [turn, next] = useState(0), [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    const ready = runs?.filter((r) => r.status === "ready").at(-1);
    if (!bridge || !ready || working.current) return;
    working.current = true;
    void (async () => {
      try {
        const job = (await claim({ id: ready.id })) as Job | null;
        if (job) { const o = await perform(bridge!, job); await settle({ id: job.id, outcome: o.outcome, evidence: o.evidence, ...(o.output !== undefined ? { output: o.output } : {}), ...(o.error ? { error: o.error } : {}), ...(o.verified !== undefined ? { verified: o.verified } : {}) }); }
      } catch (e) { if ((e as { code?: string }).code !== "FAILED_PRECONDITION") setProblem(`A result could not be recorded: ${(e as Error).message}`); /* else another panel of this person has it */ } finally { working.current = false; next((n) => n + 1); }
    })();
  }, [runs, turn, claim, settle]);
  return problem;
}

function Workspace({ can }: { can: (p: string) => boolean }) {
  const [tab, setTab] = useState<Tab>("app"), [chosen, choose] = useState<string | null>(null);
  const { site, page, problem } = usePage(can("everywhere.observe"));
  const hereId = useQuery(api.catalog.byOrigin, site?.allowed ? { origin: site.origin } : "skip") ?? null;
  // The application beside the panel is the subject, unless the person picked another in the Library.
  const id = chosen ?? hereId, app = useQuery(api.catalog.application, id ? { id } : "skip") ?? null;
  useEffect(() => choose(null), [site?.origin]);
  const runs = useQuery(api.runs.list), sweep = useMutation(api.runs.sweep);
  const lost = useRunner(runs);
  useEffect(() => { if (can("everywhere.operate")) void sweep().catch(() => undefined); }, [sweep, can]);
  const waiting = runs?.filter((r) => r.status === "awaiting_approval") ?? [];
  const known = id && app;
  return (
    <main className="page">
      <header className="row between">
        <div className="grow">
          <h1>{known ? app.name : site ? new URL(site.origin).host : "Everywhere"}</h1>
          <p className="muted small">{known ? new URL(app.origin).host : site ? (site.allowed ? "Looking at it for the first time" : "Not allowed yet") : bridge ? "Open a web application beside this panel" : "Choose an application in the Library"}{known && page && !chosen ? ` · ${page.title}` : ""}</p>
        </div>
        {known && <StatusIndicator tone={app.stage === "UNDERSTOOD" ? "positive" : "progress"} label={app.stage === "UNDERSTOOD" ? "Understood" : "Getting to know it"} />}
      </header>
      <Problem error={problem ?? lost} />
      {waiting.length > 0 && <Approvals runs={waiting} />}
      <Tabs label="Everywhere" active={tab} onSelect={(t) => setTab(t as Tab)} panelId="view" tabs={[{ id: "app", label: "This app" }, { id: "can", label: "What it can do" }, { id: "trust", label: "Trust" }, { id: "library", label: "Library" }]} />
      <TabPanel id="view" active={tab}>
        {tab === "app" && <ThisApp site={site} page={chosen ? null : page} app={app} runs={runs ?? []} canOperate={can("everywhere.operate")} go={setTab} />}
        {tab === "can" && <Capabilities app={app} runs={runs ?? []} canOperate={can("everywhere.operate")} canPublish={can("everywhere.publish")} />}
        {tab === "trust" && <Trust canPublish={can("everywhere.publish")} canManage={can("tenant.members.manage")} />}
        {tab === "library" && <Library canOperate={can("everywhere.operate")} canPublish={can("everywhere.publish")} open={(x) => { choose(x === hereId ? null : x); setTab("can"); }} />}
      </TabPanel>
    </main>
  );
}
