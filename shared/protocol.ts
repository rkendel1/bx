/** What the side panel asks of the page script, and what it answers. Only the panel can ask: pages cannot reach it. */
import type { Mechanism, ObservationBatch } from "./discovery/types.js";

export interface Outcome {
  /** succeeded and failed are facts; unknown means it may have happened and nobody may repeat it. */
  outcome: "succeeded" | "failed" | "unknown";
  output?: unknown;
  error?: string;
  /** What was seen, in words, each a statement the page or its server made. */
  evidence: string[];
  verified?: boolean;
}

export type PageRequest =
  | { type: "everywhere.ping" }
  | { type: "everywhere.collect" }
  | { type: "everywhere.read" }
  | { type: "everywhere.http"; origin: string; mechanism: Extract<Mechanism, { kind: "http" }>; input: Record<string, unknown> }
  | { type: "everywhere.table"; origin: string; table: string }
  | { type: "everywhere.form.read"; origin: string; form: string; fields: string[] }
  | { type: "everywhere.form.fill"; origin: string; form: string; values: Record<string, unknown> }
  | { type: "everywhere.form.submit"; origin: string; form: string; submit: string }
  | { type: "everywhere.form.outcome"; origin: string; form: string };

export interface Collected {
  /** What the page calls itself, for the panel's header and a question the person shares: not stored. */
  title: string;
  batch: ObservationBatch;
  /** The record this page is about, when its address names one. */
  record: { entity: string; id: string; label: string } | null;
}
