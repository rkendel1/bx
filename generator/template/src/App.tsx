import { useState } from "react";
import { SignIn, useAction, useAuth, useQuery } from "@feltdb/feltkit/react";
import { Alert, Button, EmptyState, Loading, MetadataList } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import { blueprint } from "../feltkit/blueprint";
import { Act, Problem, Result, RunStatus, short, useAct, useInput, when } from "./ui";

export function App() {
  const auth = useAuth();
  if (auth.loading) return <main className="signin"><Loading what="{{title}}" /></main>;
  if (!auth.user) return <main className="signin"><h1>{{title}}</h1><SignIn /></main>;
  if (!auth.can("work.read")) return <main className="signin"><h1>{{title}}</h1><Alert tone="attention">You are signed in, but nobody has given you a role here yet. Ask whoever runs this application.</Alert></main>;
  return <Work can={(p) => auth.can(p)} />;
}

function Work({ can }: { can: (p: string) => boolean }) {
  const runs = useQuery(api.work.list), approve = useAction(api.work.approve), deny = useAction(api.work.deny);
  const waiting = (runs ?? []).filter((r) => r.status === "awaiting_approval");
  return (
    <main className="page">
      <header className="stack tight"><h1>{{title}}</h1><p className="muted small">{blueprint.sources.map((s) => s.name).join(" and ")}</p></header>
      {waiting.map((r) => { const step = (r.definition as any).steps[r.step], items = r.items as any[], o = blueprint.operations.find((x) => x.id === step.operation)!; return (
        <Alert key={r.id} tone="attention"><div className="stack"><strong>{o.title}: {items.filter((i) => i.status === "waiting").length} to approve</strong>
          <Result label="What will be sent" value={items.map((i, n) => ({ id: String(n + 1), ...Object.fromEntries(Object.entries(i.input).map(([k, v]) => [k === "id" ? "record" : k, v])), ...(i.error ? { "left out": i.error } : {}) }))} />
          <div className="row"><Act label="Approve" variant="primary" disabled={!can("work.approve")} run={() => approve.run({ id: r.id })} /><Act label="Don’t" disabled={!can("work.approve")} run={() => deny.run({ id: r.id })} /></div></div></Alert>); })}
      {blueprint.workflows.length > 0 && <section className="stack"><h2>Workflows</h2><ul className="list">{blueprint.workflows.map((w) => <Start key={w.id} title={w.name} about={w.description} input={{ type: "object", properties: Object.fromEntries(w.definition.inputs.map((i) => [i, { type: "string" }])), required: w.definition.inputs }} what={{ workflow: w.id }} allowed={can("work.run")} open />)}</ul></section>}
      <section className="stack"><h2>Operations</h2><ul className="list">{blueprint.operations.map((o) => <Start key={o.id} title={o.title} about={`${blueprint.sources.find((s) => s.slug === o.source)!.name} · ${o.effect === "write" ? "changes data" : "reads"}`} input={o.input} what={{ operation: o.id }} allowed={can("work.run")} />)}</ul></section>
      <section className="stack"><h2>Runs</h2>{!runs ? <Loading what="runs" /> : runs.length ? <ul className="list" aria-label="Runs">{runs.map((r) => <Run key={r.id} r={r} />)}</ul> : <EmptyState title="Nothing has run yet" body="Start a workflow or an operation." />}</section>
    </main>
  );
}

function Start({ title, about, input, what, allowed, open: shown = false }: { title: string; about: string; input: any; what: object; allowed: boolean; open?: boolean }) {
  const [open, setOpen] = useState(shown), start = useAction(api.work.start), form = useInput(input), a = useAct();
  return <li className="stack"><div className="row between"><span className="grow"><strong>{title}</strong><span className="muted small"> {about}</span></span>{!open && <Button label="Open" size="sm" onClick={() => setOpen(true)} />}</div>
    {open && <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.act(() => start.run({ ...what, input: form.input() } as never)); }}>{form.view}<Problem error={a.error} /><div><Button label="Start" type="submit" size="sm" variant="primary" busy={a.busy} disabled={!allowed} /></div></form>}</li>;
}

function Run({ r }: { r: any }) {
  const [open, setOpen] = useState(false);
  return <li className="pick"><button aria-expanded={open} onClick={() => setOpen(!open)}><span className="row between"><span className="grow">{r.title}</span><RunStatus of={r.status} /><span className="muted small">{when(r.createdAt)}</span></span></button>
    {open && <div className="stack inset">{r.error && <Alert tone="attention">{r.error}</Alert>}
      {r.definition.steps.filter((s: any) => s.id in r.results).map((s: any) => { const v = r.results[s.id]; return <div key={s.id} className="stack tight"><h3>{s.id}</h3>{s.kind === "match" ? <><p className="small">{v.matched} agree, {v.differences.length} differ, {v.onlyLeft.length} only on the first side, {v.onlyRight.length} only on the second.</p>{v.differences.length > 0 && <Result label="Differences" value={v.differences.map((d: any) => ({ id: d.key, ...Object.fromEntries(d.fields.flatMap((f: any) => [[`${f.left} (first)`, f.leftValue], [`${f.right} (second)`, f.rightValue]])) }))} />}</>
        : Array.isArray(v) && v[0]?.input ? <MetadataList items={v.map((x: any, n: number) => ({ label: `Change ${n + 1}`, value: `${short(x.input)}${x.verified ? ": the record shows it" : ""}` }))} /> : <Result label={s.id} value={v} />}</div>; })}</div>}</li>;
}
