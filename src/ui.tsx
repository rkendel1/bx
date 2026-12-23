/** Small shared pieces: how a stage, a run and a value read, everywhere the same. */
import { useId, useState, type ReactNode } from "react";
import { Alert, Button, Checkbox, DataTable, MetadataList, Select, StatusIndicator, TextField, type Tone } from "@stack-ui/react";
import type { Shape } from "../shared/discovery/types";

export const STAGE: Record<string, { tone: Tone; label: string; means: string }> = {
  CANDIDATE: { tone: "attention", label: "Seen, not checked", means: "The application does this. Nobody has checked that it works as we recorded it." },
  VALIDATED: { tone: "progress", label: "Checked", means: "It was run here and what came back was checked. It is not available to others yet." },
  AVAILABLE: { tone: "positive", label: "Available", means: "The workspace and Org EVE can use it. Changes still need your approval each time." },
  DEPRECATED: { tone: "neutral", label: "Withdrawn", means: "Nobody can use it." },
};
export const RUN: Record<string, { tone: Tone; label: string }> = {
  awaiting_approval: { tone: "attention", label: "Waiting for you" }, ready: { tone: "progress", label: "Starting" }, running: { tone: "progress", label: "Running" }, succeeded: { tone: "positive", label: "Done" },
  failed: { tone: "critical", label: "Failed" }, unknown: { tone: "unknown", label: "May have happened" }, denied: { tone: "neutral", label: "You said no" }, expired: { tone: "neutral", label: "Expired" }, stopped: { tone: "neutral", label: "Stopped" },
};
export const Stage = ({ of }: { of: string }) => <StatusIndicator tone={STAGE[of]!.tone} label={STAGE[of]!.label} />;
export const RunStatus = ({ of }: { of: string }) => <StatusIndicator tone={RUN[of]!.tone} label={RUN[of]!.label} />;

/** Runs something, shows that it is running, and shows the server's own words when it is refused. */
export function useAct() {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  return {
    busy, error, clear: () => setError(null),
    act: async <T,>(f: () => Promise<T>): Promise<T | undefined> => { setBusy(true); setError(null); try { return await f(); } catch (e) { setError((e as Error).message); return undefined; } finally { setBusy(false); } },
  };
}
export const Problem = ({ error }: { error: string | null }) => (error ? <Alert tone="critical">{error}</Alert> : null);
export function Act({ label, run, variant = "secondary", size = "sm", disabled }: { label: string; run: () => Promise<unknown>; variant?: "primary" | "secondary" | "danger" | "ghost"; size?: "sm" | "md"; disabled?: boolean }) {
  const a = useAct();
  return <><Button label={label} variant={variant} size={size} busy={a.busy} disabled={disabled || a.busy} onClick={() => void a.act(run)} />{a.error && <span role="alert" className="small" style={{ color: "var(--stack-color-status-critical-fg)" }}>{a.error}</span>}</>;
}

export const short = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)).slice(0, 160);

/** What came back: records as a table, one record as a list of fields. */
export function Result({ value, label }: { value: unknown; label: string }) {
  const [all, setAll] = useState(false);
  const wrapped = value && typeof value === "object" && !Array.isArray(value) ? Object.values(value).find((v) => Array.isArray(v) && v.length && typeof v[0] === "object") : undefined;
  const rows = (Array.isArray(value) ? value : wrapped) as Array<Record<string, unknown>> | undefined;
  if (rows?.length && typeof rows[0] === "object") {
    const columns = [...new Set(rows.slice(0, 20).flatMap((r) => Object.keys(r ?? {})))].filter((c) => rows.some((r) => r?.[c] !== null && typeof r?.[c] !== "object")).slice(0, 7);
    return <div className="stack tight"><div className="scroll"><DataTable label={label} columns={columns.map((c) => ({ id: c, header: c }))} rows={(all ? rows : rows.slice(0, 8)).map((r, i) => ({ key: String(r["id"] ?? i), cells: Object.fromEntries(columns.map((c) => [c, <span className="cell" title={short(r[c])}>{short(r[c])}</span>])) }))} /></div>
      {rows.length > 8 && !all && <div><Button label={`Show all ${rows.length}`} variant="ghost" size="sm" onClick={() => setAll(true)} /></div>}</div>;
  }
  if (Array.isArray(value)) return <p className="muted">{value.length ? short(value) : "No records."}</p>;
  if (value && typeof value === "object") return <MetadataList items={Object.entries(value).filter(([, v]) => v !== null && v !== "").slice(0, 24).map(([k, v]) => ({ label: k, value: short(v) }))} />;
  return value === null || value === undefined ? null : <p>{short(value)}</p>;
}

/** A form for an operation's input, from its recorded structure. Empty optional fields are not sent. */
export function useInput(shape: Shape) {
  const base = useId(), [values, set] = useState<Record<string, string | boolean>>({}), fields = Object.entries(shape.properties ?? {}).filter(([, s]) => !s.sensitive);
  const input = () => Object.fromEntries(fields.flatMap(([k, s]) => {
    const v = values[k];
    if (v === undefined || v === "") return [];
    if (typeof v === "boolean") return [[k, v]];
    if (s.type === "integer" || s.type === "number") { const n = Number(v); if (Number.isNaN(n)) throw new Error(`${k} must be a number.`); return [[k, n]]; }
    if (s.type === "object" || s.type === "array") { try { return [[k, JSON.parse(v)]]; } catch { throw new Error(`${k} must be JSON.`); } }
    return [[k, s.type === "boolean" ? v === "true" : v]];
  }));
  const view: ReactNode = fields.map(([k, s]) => {
    const common = { key: k, id: `${base}-${k}`, name: k, label: k, required: shape.required?.includes(k) ?? false }, on = (v: string | boolean) => set((x) => ({ ...x, [k]: v }));
    if (s.type === "boolean") return <Checkbox {...common} checked={values[k] === true} onChange={on} />;
    if (s.options) return <Select {...common} value={String(values[k] ?? "")} options={[{ value: "", label: "Not set" }, ...s.options]} onChange={on} />;
    return <TextField {...common} value={String(values[k] ?? "")} onChange={on} {...(s.type === "integer" || s.type === "number" ? { inputmode: "decimal" } : {})} {...(s.format ? { hint: s.format } : s.type === "object" || s.type === "array" ? { hint: "JSON" } : {})} />;
  });
  return { view, input, empty: !fields.length };
}

export const when = (t: number) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? "just now" : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(t).toLocaleDateString(); };

/** What a comparison of two lists found: the numbers, then only what differs. */
export const Compared = ({ found: v, by }: { found: any; by: string }) => <>
  <p className="small">{v.matched} agree, {v.differences.length} differ, {v.onlyLeft.length} only on the first side, {v.onlyRight.length} only on the second{v.ambiguous.length ? `, ${v.ambiguous.length} not compared because more than one record has that identifier` : ""}.</p>
  {v.differences.length > 0 && <Result label="Differences" value={v.differences.map((d: any) => ({ [by]: d.key, ...Object.fromEntries(d.fields.flatMap((f: any) => [[`${f.left} (first)`, f.leftValue], [`${f.right} (second)`, f.rightValue]])) }))} />}</>;
