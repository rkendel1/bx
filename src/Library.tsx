import { useState } from "react";
import { useFeltKit, useMutation, useQuery } from "@feltdb/feltkit/react";
import { Alert, Button, Checkbox, ConfirmAction, EmptyState, TextField } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import { WorkflowForm } from "./WorkflowForm";
import { Act, Problem, Result, RunStatus, useAct, when } from "./ui";

export function Library({ canOperate, canPublish, open }: { canOperate: boolean; canPublish: boolean; open: (id: string) => void }) {
  const apps = useQuery(api.catalog.list), forget = useMutation(api.catalog.forget), [gone, setGone] = useState<{ id: string; name: string } | null>(null), [typed, type] = useState(""), a = useAct();
  return (
    <div className="stack">
      <section className="stack"><h2>Applications</h2>
        {apps?.length ? <ul className="list">{apps.map((x) => (
          <li key={x.id} className="row between"><span className="grow"><strong>{x.name}</strong> <span className="muted small">{new URL(x.origin).host} · {x.available} of {x.operations} operations available</span></span><Button label="Open" size="sm" onClick={() => open(x.id)} />{canPublish && <Button label="Forget" size="sm" variant="ghost" onClick={() => { type(""); a.clear(); setGone(x); }} />}</li>
        ))}</ul> : <EmptyState title="No applications yet" body="Open one with the extension’s panel beside it." />}
        {gone && <ConfirmAction open title={`Forget ${gone.name}?`} description="Everything learned about it, its history and its results are deleted for the whole workspace. The application itself is not touched." confirmLabel="Forget it" requireText={gone.name} typed={typed} onTypedChange={type} busy={a.busy} {...(a.error ? { error: { message: a.error } } : {})} onCancel={() => setGone(null)} onConfirm={() => void a.act(async () => { await forget({ id: gone.id, confirm: typed }); setGone(null); })} />}
      </section>
      <Workflows canOperate={canOperate} canPublish={canPublish} />
      <Generated canPublish={canPublish} />
    </div>
  );
}

function Workflows({ canOperate, canPublish }: { canOperate: boolean; canPublish: boolean }) {
  const list = useQuery(api.workflows.list), history = useQuery(api.workflows.history), start = useMutation(api.workflows.start), [making, make] = useState(false), [input, setInput] = useState<Record<string, string>>({});
  return (
    <section className="stack"><div className="row between"><h2>Workflows</h2>{canPublish && !making && <Button label="New workflow" size="sm" onClick={() => make(true)} />}</div>
      {making ? <WorkflowForm done={() => make(false)} /> : list?.length ? <ul className="list">{list.map((w) => (
        <li key={w.id} className="stack tight"><div className="row between"><span className="grow"><strong>{w.name}</strong> <span className="muted small">{w.applications.join(" and ")}</span></span><Act label="Start" disabled={!canOperate || w.problems.length > 0} run={() => start({ id: w.id, input: Object.fromEntries((w.definition as any).inputs.map((i: string) => [i, input[`${w.id}.${i}`] ?? ""])) })} /></div>
          {w.description && <p className="small muted">{w.description}</p>}
          {w.problems.length > 0 && <Alert tone="attention">{w.problems.join(" ")}</Alert>}
          {(w.definition as any).inputs.map((i: string) => <TextField key={i} id={`input-${w.id}-${i}`} name={i} label={i} value={input[`${w.id}.${i}`] ?? ""} onChange={(v) => setInput((x) => ({ ...x, [`${w.id}.${i}`]: v }))} />)}</li>
      ))}</ul> : <p className="muted">Steps over available operations, across applications. For example: list both sides, match them, and correct what differs.</p>}
      {history && history.length > 0 && <ul className="list" aria-label="Workflow runs">{history.slice(0, 5).map((h) => <WorkflowRun key={h.id} run={h} />)}</ul>}
    </section>
  );
}

function WorkflowRun({ run: h }: { run: any }) {
  const [open, setOpen] = useState(false);
  return <li className="pick"><button aria-expanded={open} onClick={() => setOpen(!open)}><span className="row between"><span className="grow">{h.workflowName} <span className="muted small">step {Math.min(h.step + 1, h.definition.steps.length)} of {h.definition.steps.length}</span></span><RunStatus of={h.status} /><span className="muted small">{when(h.createdAt)}</span></span></button>
    {open && <div className="stack" style={{ padding: "0 var(--stack-space-3) var(--stack-space-3)" }}>{h.error && <Alert tone="attention">{h.error}</Alert>}
      {h.definition.steps.filter((s: any) => s.id in h.results).map((s: any) => { const v = h.results[s.id]; return <div key={s.id} className="stack tight"><h3>{s.id}</h3>{s.kind === "match" ? <><p className="small">{v.matched} agree, {v.differences.length} differ, {v.onlyLeft.length} only on the first side, {v.onlyRight.length} only on the second{v.ambiguous.length ? `, ${v.ambiguous.length} not compared because more than one record has that identifier` : ""}.</p>
        {v.differences.length > 0 && <Result label="Differences" value={v.differences.map((d: any) => ({ id: d.key, ...Object.fromEntries(d.fields.flatMap((f: any) => [[`${f.left} (first)`, f.leftValue], [`${f.right} (second)`, f.rightValue]])) }))} />}</> : <Result label={s.id} value={v} />}</div>; })}</div>}
  </li>;
}

function Generated({ canPublish }: { canPublish: boolean }) {
  const list = useQuery(api.blueprints.list), create = useMutation(api.blueprints.create), client = useFeltKit(), flows = useQuery(api.workflows.list) ?? [], apps = useQuery(api.catalog.list) ?? [];
  const [making, make] = useState(false), [title, setTitle] = useState(""), [chosen, setChosen] = useState<Record<string, boolean>>({}), a = useAct();
  const save = async (id: string, name: string, version: number) => {
    const file = new Blob([JSON.stringify(await client.query(api.blueprints.get, { id }), null, 2)], { type: "application/json" }), link = document.createElement("a");
    link.href = URL.createObjectURL(file); link.download = `${name}-v${version}.blueprint.json`; link.click(); setTimeout(() => URL.revokeObjectURL(link.href), 5000);
  };
  const ids = (prefix: string) => Object.keys(chosen).filter((k) => chosen[k] && k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  return (
    <section className="stack"><div className="row between"><h2>Apps made from this</h2>{canPublish && !making && <Button label="New app" size="sm" onClick={() => make(true)} />}</div>
      {making && <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.act(async () => { await create({ title, operationIds: ids("o:"), workflowIds: ids("w:") }); make(false); setTitle(""); setChosen({}); }); }}>
        <p className="muted">A standalone application that does the chosen things on its own, with its own credentials. It does not use this browser.</p>
        <TextField id="app-name" name="app-name" label="Its name" value={title} onChange={setTitle} required />
        {flows.map((w) => <Checkbox key={w.id} id={`pick-${w.id}`} name={w.id} label={`Workflow: ${w.name}`} checked={chosen[`w:${w.id}`] ?? false} onChange={(v) => setChosen((c) => ({ ...c, [`w:${w.id}`]: v }))} />)}
        {apps.filter((x) => x.available > 0).map((x) => <Choices key={x.id} id={x.id} chosen={chosen} set={(k, v) => setChosen((c) => ({ ...c, [k]: v }))} />)}
        <Problem error={a.error} />
        <div className="row"><Button label="Create" type="submit" variant="primary" size="sm" busy={a.busy} /><Button label="Cancel" size="sm" variant="ghost" onClick={() => make(false)} /></div>
      </form>}
      {list?.length ? <ul className="list">{list.map((b) => (
        <li key={b.id} className="stack tight"><div className="row between"><span className="grow"><strong>{b.title}</strong> <span className="muted small">version {b.version} · {b.sources.join(" and ")} · {b.operations} operations, {b.workflows} workflows</span></span><Act label="Download" run={() => save(b.id, b.name, b.version)} /></div>
          {b.latest && b.stale.length > 0 && <Alert tone="attention">Changed since: {b.stale.join(", ")}. Check {b.stale.length === 1 ? "it" : "them"}, then create a new version.</Alert>}</li>
      ))}</ul> : !making && <p className="muted">Turn checked operations and workflows into an application you can deploy and change.</p>}
    </section>
  );
}

function Choices({ id, chosen, set }: { id: string; chosen: Record<string, boolean>; set: (k: string, v: boolean) => void }) {
  const app = useQuery(api.catalog.application, { id });
  const ops = app?.operations.filter((o) => o.stage === "AVAILABLE") ?? [];
  return <>{ops.map((o) => { const http = (o.mechanism as { kind: string }).kind === "http"; return <Checkbox key={o.id} id={`pick-${o.id}`} name={o.id} label={`${app!.name}: ${o.title}`} disabled={!http} {...(http ? {} : { hint: "Needs a person’s browser" })} checked={chosen[`o:${o.id}`] ?? false} onChange={(v) => set(`o:${o.id}`, v)} />; })}</>;
}
