/**
 * FeltKit Everywhere: understand, operate and extend the web applications a team already uses.
 *
 * What lives where:
 *   - Discovery, and carrying out what is asked, happen in the person's own browser (extension/, src/runner.ts), inside
 *     their own session with each application. This server never holds a session, cookie or password of theirs.
 *   - This application keeps what was learned (with its evidence), decides what may run, and records what happened.
 *   - Reasoning is Org EVE's (eve/component.ts): it sees this workspace only through a person's question.
 */
import { feltkit, s } from "@feltdb/feltkit";

export const app = feltkit({
  name: "everywhere",
  description: "Understand and operate the web applications you already use, with evidence for every step.",
  roles: {
    person: [],
    owner: ["everywhere.*", "tenant.*"],
    admin: ["everywhere.read", "everywhere.observe", "everywhere.operate", "everywhere.publish", "tenant.members.manage"],
    member: ["everywhere.read", "everywhere.observe", "everywhere.operate"],
    viewer: ["everywhere.read"],
    // Org EVE's connector: only the questions people asked it, and only through them (feltkit/asks.ts).
    eve: ["eve.answer"],
  },
  auth: {
    accounts: { roles: ["person"] },
    tenant: { name: "workspace", roles: ["owner", "admin", "member", "viewer", "eve"], create: "anyone", invitations: { ttlMs: 7 * 24 * 3_600_000 } },
  },
  dev: { users: [{ id: "ada", name: "Ada Lovelace", roles: ["person"] }, { id: "lin", name: "Lin Chen", roles: ["person"] }] },
  components: {
    eve: {
      entry: "eve/component.ts",
      routes: ["/eve/"],
      required: false,
      principal: { id: "component:eve", roles: ["eve"] },
      credentials: ["org-eve"],
      network: "egress",
    },
  },
});

const by = s.object({ id: s.string(), name: s.string() });
const json = s.unknown();

/** An application someone in the workspace uses, by its origin. */
export const applications = app.collection("applications", {
  origin: s.string({ maxLength: 300 }),
  name: s.string({ maxLength: 120 }),
  stage: s.enum(["DISCOVERED", "UNDERSTOOD"]),
  navigation: json,
  discoveredBy: by,
  discoveredAt: s.number(),
  observedAt: s.number(),
}, { tenant: true, unique: [["origin"]] });

export const pages = app.collection("pages", {
  applicationId: s.string(),
  path: s.string({ maxLength: 500 }),
  title: s.string({ maxLength: 200 }),
  kind: s.string(),
  structure: json,
  version: s.number(),
  observedAt: s.number(),
}, { tenant: true, unique: [["applicationId", "path"]] });

export const entities = app.collection("entities", {
  applicationId: s.string(),
  name: s.string({ maxLength: 80 }),
  fields: json,
  identifier: s.optional(s.string()),
  relationships: json,
  observations: s.number(),
  observedAt: s.number(),
}, { tenant: true, unique: [["applicationId", "name"]] });

/**
 * One thing an application can do. Its stage says what we know: CANDIDATE (seen), VALIDATED (run here, and what came back
 * was checked), AVAILABLE (someone who may publish allowed the workspace to use it), DEPRECATED (withdrawn).
 */
export const operations = app.collection("operations", {
  applicationId: s.string(),
  key: s.string({ maxLength: 800 }),
  name: s.string({ maxLength: 120 }),
  title: s.string({ maxLength: 160 }),
  effect: s.enum(["read", "write"]),
  entity: s.optional(s.string()),
  mechanism: json,
  input: json,
  output: json,
  stage: s.enum(["CANDIDATE", "VALIDATED", "AVAILABLE", "DEPRECATED"]),
  confidence: s.enum(["low", "medium", "high"]),
  limitations: s.array(s.string()),
  observations: s.number(),
  failures: s.number(),
  version: s.number(),
  observedAt: s.number(),
  validatedAt: s.optional(s.number()),
  publishedBy: s.optional(by),
}, { tenant: true, unique: [["applicationId", "key"], ["applicationId", "name"]] });

/** Why we believe something, and what happened. Append-only, in words and structure: never request or response bodies. */
export const evidence = app.collection("evidence", {
  applicationId: s.string(),
  operationId: s.optional(s.string()),
  runId: s.optional(s.string()),
  kind: s.enum(["observed", "correlated", "changed", "validated", "not-validated", "executed", "failed", "unknown", "published", "withdrawn", "denied"]),
  summary: s.string({ maxLength: 600 }),
  by,
  at: s.number(),
}, { tenant: true, indexes: [{ fields: ["operationId", "at"], directions: ["asc", "desc"] }, { fields: ["applicationId", "at"], directions: ["asc", "desc"] }] });

/** One use of an operation, performed in one person's browser. Its input never changes after it is asked for. */
export const runs = app.collection("runs", {
  applicationId: s.string(),
  operationId: s.string(),
  operationVersion: s.number(),
  purpose: s.enum(["validate", "use"]),
  input: json,
  status: s.enum(["awaiting_approval", "ready", "running", "succeeded", "failed", "unknown", "denied", "expired"]),
  effect: s.enum(["read", "write"]),
  person: by,
  personId: s.string(),
  requestedBy: s.enum(["person", "eve", "workflow"]),
  reason: s.optional(s.string({ maxLength: 500 })),
  askId: s.optional(s.string()),
  requestKey: s.optional(s.string()),
  workflowRunId: s.optional(s.string()),
  stepId: s.optional(s.string()),
  approvedAt: s.optional(s.number()),
  leaseUntil: s.optional(s.number()),
  output: s.optional(json),
  error: s.optional(s.string({ maxLength: 600 })),
  verified: s.optional(s.boolean()),
  createdAt: s.number(),
  finishedAt: s.optional(s.number()),
}, { tenant: true, indexes: [{ fields: ["personId"] }, { fields: ["workflowRunId"] }, { fields: ["createdAt"] }] });

export const workflows = app.collection("workflows", {
  name: s.string({ minLength: 1, maxLength: 80 }),
  description: s.string({ maxLength: 500 }),
  definition: json,
  version: s.number(),
  createdBy: by,
  updatedAt: s.number(),
}, { tenant: true, unique: [["name"]] });

export const workflowRuns = app.collection("workflowRuns", {
  workflowId: s.string(),
  workflowName: s.string(),
  definition: json,
  input: json,
  results: json,
  step: s.number(),
  status: s.enum(["running", "succeeded", "failed", "stopped"]),
  error: s.optional(s.string({ maxLength: 600 })),
  person: by,
  personId: s.string(),
  askId: s.optional(s.string()),
  createdAt: s.number(),
  finishedAt: s.optional(s.number()),
}, { tenant: true, indexes: [{ fields: ["createdAt"] }, { fields: ["personId"] }] });

/** A question to Org EVE, and the only door it has into this workspace: what the asker shared, for as long as it is open. */
export const asks = app.collection("asks", {
  handle: s.string(),
  text: s.string({ minLength: 1, maxLength: 4000 }),
  applicationId: s.optional(s.string()),
  shared: json,
  person: by,
  personId: s.string(),
  status: s.enum(["waiting", "working", "answered", "failed"]),
  session: s.optional(s.string()),
  answer: s.optional(s.string({ maxLength: 20000 })),
  activity: s.array(s.object({ at: s.number(), text: s.string() })),
  createdAt: s.number(),
  expiresAt: s.number(),
}, { tenant: true, unique: [["handle"]], indexes: [{ fields: ["createdAt"] }, { fields: ["personId"] }] });

/** Org EVE's last check-in for this workspace: which organization answered, and until when its credential lasts. */
export const eveConnections = app.collection("eveConnections", {
  key: s.literal("org-eve"),
  organization: s.string({ maxLength: 200 }),
  address: s.string({ maxLength: 300 }),
  expiresAt: s.optional(s.string()),
  at: s.number(),
}, { tenant: true, unique: [["key"]] });

/** A frozen description of an application to build: everything it needs, and nothing of the session it was learned in. */
export const blueprints = app.collection("blueprints", {
  name: s.string({ maxLength: 40 }),
  title: s.string({ maxLength: 80 }),
  version: s.number(),
  document: json,
  createdBy: by,
  createdAt: s.number(),
}, { tenant: true, unique: [["name", "version"]] });
