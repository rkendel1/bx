import { useState } from "react";
import { useMutation, useQuery } from "@feltdb/feltkit/react";
import { ActivityTimeline, Alert, Button, EmptyState, Loading, MetadataList } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import type { Shape } from "../shared/discovery/types";
import { Run } from "./ThisApp";
import { Act, Problem, Stage, STAGE, useAct, useInput, when } from "./ui";

export function Capabilities({ app, runs, canOperate, canPublish }: { app: any; runs: any[]; canOperate: boolean; canPublish: boolean }) {
  const [id, open] = useState<string | null>(null);
  if (!app) return <EmptyState title="No application yet" body="Open one beside this panel, or choose one in the Library." />;
  if (id && app.operations.some((o: any) => o.id === id)) return <Operation key={id} id={id} runs={runs.filter((r) => r.operationId === id && r.status !== "awaiting_approval").slice(0, 5)} canOperate={canOperate} canPublish={canPublish} back={() => open(null)} />;
  const order = ["AVAILABLE", "VALIDATED", "CANDIDATE", "DEPRECATED"], ops = [...app.operations].sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage) || (a.title < b.title ? -1 : 1));
  const item = (o: any) => <li key={o.id} className="pick"><button onClick={() => open(o.id)}><span className="row between"><span className="grow">{o.title}<span className="muted small"> · {o.effect === "write" ? "changes data" : "reads"}</span></span><Stage of={o.stage} /></span></button></li>;
  const main = ops.filter((o) => !o.background), quiet = ops.filter((o) => o.background), names = new Set(quiet.map((o) => o.entity)), things = app.entities.filter((e: any) => !names.has(e.name));
  return (
    <div className="stack">
      {ops.length ? <><ul className="list" aria-label="Operations">{main.map(item)}</ul>
        {quiet.length > 0 && <details><summary className="small">{quiet.length} requests the application makes for itself</summary><ul className="list" aria-label="Background requests">{quiet.map(item)}</ul></details>}</> : <EmptyState title="Nothing seen yet" body="Use the application with this panel open. What it does appears here." />}
      {things.length > 0 && <section className="stack"><h2>What it works with</h2><ul className="list">{things.map((e: any) => (
        <li key={e.id}><details><summary><strong style={{ color: "var(--stack-color-text-default)" }}>{e.name.replace(/-/g, " ")}</strong> <span className="small">{Object.keys(e.fields).length} fields{e.relationships.length ? `, linked to ${e.relationships.map((r: any) => r.entity).join(", ")}` : ""}</span></summary>
          <MetadataList items={Object.entries(e.fields as Record<string, Shape>).map(([k, v]) => ({ label: k, value: v.sensitive ? "sensitive: never read" : `${v.format ?? v.type}${k === e.identifier ? ", identifies the record" : ""}`, mono: true }))} /></details></li>
      ))}</ul></section>}
      {app.pages.length > 0 && <section className="stack"><h2>Pages seen</h2><p className="muted small">{app.pages.map((p: any) => p.path).slice(0, 20).join("  ·  ")}</p></section>}
      <section className="stack"><h2>History</h2><ActivityTimeline label="What was learned and done" items={app.evidence.slice(0, 12).map((e: any) => ({ id: e.id, at: e.at, actor: e.by.name, summary: e.summary }))} /></section>
    </div>
  );
}

function Operation({ id, runs, canOperate, canPublish, back }: { id: string; runs: any[]; canOperate: boolean; canPublish: boolean; back: () => void }) {
  const o = useQuery(api.catalog.operation, { id });
  return <div className="stack"><div><Button label="All operations" variant="ghost" size="sm" onClick={back} /></div>{o ? <Known o={o} runs={runs} canOperate={canOperate} canPublish={canPublish} /> : <Loading what="the operation" />}</div>;
}

function Known({ o, runs, canOperate, canPublish }: { o: any; runs: any[]; canOperate: boolean; canPublish: boolean }) {
  const use = useMutation(api.runs.use), check = useMutation(api.runs.check), publish = useMutation(api.catalog.publish), withdraw = useMutation(api.catalog.withdraw), form = useInput(o.input as Shape), a = useAct();
  const usable = o.stage === "AVAILABLE", start = () => a.act(() => (usable ? use : check)({ operationId: o.id, input: form.input() }));
  return (
    <>
      <div className="row between"><h2 className="grow">{o.title}</h2><Stage of={o.stage} /></div>
      <p className="muted">{STAGE[o.stage]!.means}</p>
      {o.stage !== "DEPRECATED" && <form className="stack" onSubmit={(e) => { e.preventDefault(); void start(); }}>
        {form.view}
        {!usable && o.effect === "write" && <Alert tone="attention">Checking this really makes the change, in your account. Use a record made for testing.</Alert>}
        <Problem error={a.error} />
        <div className="row"><Button label={usable ? (o.effect === "write" ? "Prepare" : "Run") : o.stage === "VALIDATED" ? "Check again" : "Check it"} type="submit" variant="primary" size="sm" busy={a.busy} disabled={!canOperate} />
          {o.stage === "VALIDATED" && canPublish && <Act label="Make available" run={() => publish({ id: o.id })} />}
          {(o.stage === "AVAILABLE" || o.stage === "VALIDATED") && canPublish && <Act label="Withdraw" variant="ghost" run={() => withdraw({ id: o.id })} />}</div>
      </form>}
      {o.stage === "DEPRECATED" && canPublish && o.validatedAt && <div><Act label="Make available again" run={() => publish({ id: o.id })} /></div>}
      {runs.length > 0 && <ul className="list" aria-label="Runs">{runs.map((r) => <Run key={r.id} run={r} />)}</ul>}
      {o.limitations.length > 0 && <section className="stack tight"><h3>Good to know</h3><ul className="small">{o.limitations.map((l: string) => <li key={l}>{l}</li>)}</ul></section>}
      <section className="stack"><h3>Why we believe this</h3><ActivityTimeline label="Evidence" items={o.evidence.map((e: any) => ({ id: e.id, at: e.at, actor: e.by.name, summary: e.summary }))} /></section>
      <details><summary className="small">For developers</summary>
        <MetadataList items={[{ label: "Name", value: o.name, mono: true }, { label: "Version", value: o.version }, { label: "Confidence", value: `${o.confidence}, seen ${o.observations} times` }, { label: "Last seen", value: when(o.observedAt) }, { label: "Last checked", value: o.validatedAt ? when(o.validatedAt) : "never" }]} />
        <pre>{JSON.stringify({ mechanism: o.mechanism, input: o.input, output: o.output }, null, 2)}</pre></details>
    </>
  );
}
