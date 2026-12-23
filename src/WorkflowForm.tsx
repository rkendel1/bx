import { useState } from "react";
import { useFeltKit, useMutation, useQuery } from "@feltdb/feltkit/react";
import { Button, Select, TextField } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import type { Shape } from "../shared/discovery/types";
import type { Definition, Step, Value } from "../shared/workflow";
import { Problem, useAct } from "./ui";

interface Op { id: string; title: string; app: string; input: Shape; output: Shape; effect: string; itemsAt?: string }
interface Draft { id: string; kind: "operation" | "match"; operation: string; input: Record<string, string>; each: string; left: string; right: string; on: [string, string]; compare: Array<[string, string]> }
const blank = (n: number): Draft => ({ id: `step${n}`, kind: "operation", operation: "", input: {}, each: "", left: "", right: "", on: ["", ""], compare: [["", ""]] });

/** "{step1/0/id}" is a value from an earlier step, "{item/id}" one of the item being repeated over; anything else is itself. */
export function parseValue(text: string, shape: Shape | undefined): Value {
  const m = /^\{([a-z$][a-z0-9]*)((?:\/[^{}]*)?)\}$/.exec(text.trim());
  if (m) return { from: m[1] === "item" ? "$item" : m[1] === "input" ? "$input" : m[1]!, ...(m[2] ? { at: m[2] } : {}) };
  return shape?.type === "integer" || shape?.type === "number" ? Number(text) : shape?.type === "boolean" ? text === "true" : text;
}

export function WorkflowForm({ done }: { done: () => void }) {
  const client = useFeltKit(), save = useMutation(api.workflows.save), apps = useQuery(api.catalog.list) ?? [], a = useAct();
  const [name, setName] = useState(""), [description, setDescription] = useState(""), [inputs, setInputs] = useState(""), [steps, setSteps] = useState<Draft[]>([blank(1)]), [ops, setOps] = useState<Op[] | null>(null);
  if (!ops && apps.length) void Promise.all(apps.map((x) => client.query(api.catalog.application, { id: x.id }))).then((all) => setOps(all.flatMap((x) => (x ? x.operations.filter((o) => o.stage === "AVAILABLE").map((o) => ({ id: o.id, title: o.title, app: x.name, input: o.input as Shape, output: o.output as Shape, effect: o.effect, ...((o.mechanism as any).itemsAt ? { itemsAt: (o.mechanism as any).itemsAt } : {}) })) : []))));
  const set = (i: number, patch: Partial<Draft>) => setSteps((all) => all.map((s, n) => (n === i ? { ...s, ...patch } : s))), op = (id: string) => ops?.find((o) => o.id === id);
  // Lists an earlier step produces: an operation's records, or one part of a comparison.
  const lists = (before: number) => steps.slice(0, before).flatMap((s) => (s.kind === "match" ? [["differences", "what differs"], ["onlyLeft", "only on the first side"], ["onlyRight", "only on the second side"]].map(([k, l]) => ({ value: `${s.id}|/${k}`, label: `${s.id}: ${l}` })) : s.operation ? [{ value: `${s.id}|${op(s.operation)?.itemsAt ?? ""}`, label: `${s.id}: ${op(s.operation)?.title ?? ""}` }] : []));
  const fields = (list: string) => { const s = steps.find((x) => x.id === list.split("|")[0]), o = s && op(s.operation); let x: Shape | undefined = o?.output; for (const p of (o?.itemsAt ?? "").split("/").filter(Boolean)) x = x?.properties?.[p]; return Object.keys(x?.items?.properties ?? {}); };
  const ref = (v: string) => { const [from, at] = v.split("|"); return { from: from!, ...(at ? { at } : {}) }; };
  const build = (): Definition => ({
    inputs: inputs.split(",").map((x) => x.trim()).filter(Boolean),
    steps: steps.map((s): Step => (s.kind === "match" ? { id: s.id, kind: "match", left: ref(s.left), right: ref(s.right), on: s.on, compare: s.compare.filter(([l, r]) => l && r) } : { id: s.id, kind: "operation", operation: s.operation, ...(s.each ? { each: ref(s.each) } : {}), input: Object.fromEntries(Object.entries(s.input).filter(([, v]) => v !== "").map(([k, v]) => [k, parseValue(v, op(s.operation)?.input.properties?.[k])])) })),
  });
  const pick = (key: string, label: string, value: string, options: Array<{ value: string; label: string }>, on: (v: string) => void) => <Select id={`pick-${key}`} name={`pick-${key}`} label={label} value={value} options={[{ value: "", label: "Choose" }, ...options]} onChange={on} />;
  const names = (l: string[]) => l.map((f) => ({ value: f, label: f }));
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); void a.act(async () => { await save({ name, description, definition: build() }); done(); }); }}>
      <TextField id="wf-name" name="wf-name" label="Name" value={name} onChange={setName} required />
      <TextField id="wf-what" name="wf-what" label="What it does" value={description} onChange={setDescription} />
      <TextField id="wf-asks" name="wf-asks" label="Asks for (optional)" hint="Names, separated by commas. Use one as {input/name}." value={inputs} onChange={setInputs} />
      {steps.map((s, i) => (
        <section key={i} className="stack">
          <div className="row between"><h3>Step {i + 1}: {s.id}</h3>{steps.length > 1 && <Button label="Remove" size="sm" variant="ghost" onClick={() => setSteps((x) => x.filter((_, n) => n !== i))} />}</div>
          <Select id={`do-${i}`} name={`do-${i}`} label="Do" value={s.kind} options={[{ value: "operation", label: "Use an operation" }, { value: "match", label: "Compare two lists" }]} onChange={(v) => set(i, { kind: v as Draft["kind"] })} />
          {s.kind === "operation" ? <>
            {pick(`${i}-1`, "Operation", s.operation, (ops ?? []).map((o) => ({ value: o.id, label: `${o.app}: ${o.title}` })), (v) => set(i, { operation: v, input: {} }))}
            {i > 0 && <Select id={`each-${i}`} name={`each-${i}`} label="Repeat" value={s.each} options={[{ value: "", label: "Once" }, ...lists(i).map((l) => ({ ...l, label: `For each of ${l.label}` }))]} onChange={(v) => set(i, { each: v })} />}
            {Object.entries(op(s.operation)?.input.properties ?? {}).filter(([, x]) => !x.sensitive).map(([k]) => <TextField key={k} id={`in-${i}-${k}`} name={`in-${i}-${k}`} label={k} hint={i > 0 ? (s.each ? "A value, or {item/…} for a field of each item" : "A value, or {step1/…} for a field of an earlier step") : undefined} value={s.input[k] ?? ""} onChange={(v) => set(i, { input: { ...s.input, [k]: v } })} />)}
          </> : <>
            {pick(`${i}-2`, "First list", s.left, lists(i), (v) => set(i, { left: v }))}{pick(`${i}-3`, "Second list", s.right, lists(i), (v) => set(i, { right: v }))}
            {pick(`${i}-4`, "Identifies a record in the first", s.on[0], names(fields(s.left)), (v) => set(i, { on: [v, s.on[1]] }))}{pick(`${i}-5`, "The same in the second", s.on[1], names(fields(s.right)), (v) => set(i, { on: [s.on[0], v] }))}
            {s.compare.map((c, n) => <div key={n} className="row"><div className="grow">{pick(`${i}-6-${n}`, "Compare", c[0], names(fields(s.left)), (v) => set(i, { compare: s.compare.map((x, m) => (m === n ? [v, x[1]] : x)) }))}</div><div className="grow">{pick(`${i}-7-${n}`, "With", c[1], names(fields(s.right)), (v) => set(i, { compare: s.compare.map((x, m) => (m === n ? [x[0], v] : x)) }))}</div></div>)}
            <div><Button label="Compare another field" size="sm" variant="ghost" onClick={() => set(i, { compare: [...s.compare, ["", ""]] })} /></div>
          </>}
        </section>
      ))}
      <Problem error={a.error} />
      <div className="row"><Button label="Add a step" size="sm" onClick={() => setSteps((x) => [...x, blank(x.length + 1 + (x.some((s) => s.id === `step${x.length + 1}`) ? 1 : 0))])} /><Button label="Save workflow" type="submit" variant="primary" size="sm" busy={a.busy} /><Button label="Cancel" size="sm" variant="ghost" onClick={done} /></div>
    </form>
  );
}
