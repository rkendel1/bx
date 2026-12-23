import { useMutation } from "@feltdb/feltkit/react";
import { Alert, MetadataList } from "@stack-ui/react";
import { api } from "../feltkit/_generated/api";
import { Act, short } from "./ui";

/** Every change, with exactly what will be sent and to where. Shown on every tab: nothing changes without it. */
export function Approvals({ runs }: { runs: Array<{ id: string; title: string; application: string; origin: string; input: any; purpose: string; requestedBy: string; reason?: string | undefined }> }) {
  const approve = useMutation(api.runs.approve), deny = useMutation(api.runs.deny);
  return <>{runs.slice(0, 5).map((r) => (
    <Alert key={r.id} tone="attention" title={`${r.title} in ${r.application}?`} actions={<div className="row"><Act label="Approve" variant="primary" run={() => approve({ id: r.id })} /><Act label="Don’t" run={() => deny({ id: r.id })} /></div>}>
      <div className="stack tight">
        <p className="small muted">{r.requestedBy === "eve" ? "Org EVE proposes this." : r.requestedBy === "workflow" ? "A workflow you started reached this step." : r.purpose === "validate" ? "This checks the operation by really doing it." : "You asked for this."} It is done as you, in {new URL(r.origin).host}.</p>
        {r.reason && r.requestedBy === "eve" && <p className="small">“{r.reason}”</p>}
        <MetadataList items={Object.entries(r.input as object).map(([k, v]) => ({ label: k, value: short(v) }))} />
      </div>
    </Alert>
  ))}{runs.length > 5 && <p className="muted small">{runs.length - 5} more after these.</p>}</>;
}
