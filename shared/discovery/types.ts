/**
 * What discovery produces. Everything here is an OBSERVATION of an application, made in a person's browser: names,
 * types and structure, never the values that passed through. Text in it (labels, headings, field names) was written by
 * the observed application and is untrusted data wherever it goes.
 */
export type ShapeType = "object" | "array" | "string" | "integer" | "number" | "boolean" | "null" | "unknown";

/** The structure of a JSON value, without the value. */
export interface Shape {
  type: ShapeType;
  /** For strings: date-time, date, email, uuid, url. */
  format?: string;
  nullable?: true;
  /** The name says this may hold a secret or personal identifier: its value is never kept or shown. */
  sensitive?: true;
  properties?: Record<string, Shape>;
  /** Properties present in every sample seen. */
  required?: string[];
  items?: Shape;
  /** The choices a form offers for a field, as its labels. */
  options?: string[];
}

export interface FieldShape {
  name: string;
  label: string;
  /** text, number, boolean, date, choice, longtext, email, url, file, hidden, password. */
  type: string;
  required: boolean;
  options?: string[];
  sensitive?: true;
}

export interface FormShape {
  key: string;
  title: string;
  method: "GET" | "POST" | "NONE";
  /** The path it submits to, as a template. */
  action: string;
  fields: FieldShape[];
  /** The accessible names of its submit buttons, in order. */
  submits: string[];
}

export interface TableShape {
  key: string;
  title: string;
  columns: string[];
  rows: number;
  /** Where a row's own link goes, as a template ("/projects/{id}"), when every linked row agrees. */
  rowPath?: string;
}

export interface PageSnapshot {
  origin: string;
  /** The page's path as a template: "/projects/{id}". */
  path: string;
  title: string;
  heading: string;
  kind: "list" | "detail" | "form" | "other";
  landmarks: string[];
  navigation: Array<{ label: string; path: string }>;
  forms: FormShape[];
  tables: TableShape[];
  /** Buttons and other controls outside forms: accessible name and role. */
  controls: Array<{ name: string; role: string }>;
}

export interface QueryParam {
  name: string;
  type: ShapeType;
  role: "page" | "limit" | "search" | "sort" | "filter";
}

/** One request the page made, described. `appAuth` says how it was authorized, never with what. */
export interface RequestObservation {
  method: string;
  /** The API's origin (the page's own, or the API host it calls). */
  origin: string;
  path: string;
  pathParams: string[];
  query: QueryParam[];
  status: number;
  request?: Shape;
  response?: Shape;
  appAuth: "browser" | "header";
  /** What the person did just before, and whether the page changed just after. */
  cause?: { action: string; control: string; changedPage: boolean };
  /** How many of the values in the response were visible on the page: which reads feed what is shown. */
  shown?: { values: number; visible: number };
}

export interface ObservationBatch {
  page: PageSnapshot;
  requests: RequestObservation[];
}

/** How an operation is carried out. Deterministic: no operation is a set of screen coordinates. */
export type Mechanism =
  | { kind: "http"; origin: string; method: string; path: string; pathParams: string[]; query: string[]; body: string[]; itemsAt?: string }
  | { kind: "table"; path: string; pathParams: string[]; table: string; columns: string[]; query: string[] }
  | { kind: "form"; path: string; pathParams: string[]; form: string; fields: string[]; submit: string };

export interface OperationDraft {
  key: string;
  name: string;
  title: string;
  effect: "read" | "write";
  entity?: string;
  mechanism: Mechanism;
  input: Shape;
  output: Shape;
  limitations: string[];
}

export interface EntityDraft {
  name: string;
  fields: Record<string, Shape>;
  identifier?: string;
  relationships: Array<{ field: string; entity: string; basis: string }>;
}
