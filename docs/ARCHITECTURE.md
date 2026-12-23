# Architecture

## What existed, and what this adds

| Need | Boundry layer that already does it | Added here |
|---|---|---|
| Extension package, side panel, sign-in, a hosted instance | FeltKit's `browser-extension` target | — |
| Accounts, workspaces, roles, invitations | FeltKit accounts and tenancy; AuthBoundry on AppBoundry | — |
| Durable model, isolation between workspaces | FeltDB, through tenant-scoped FeltKit collections | the collections |
| Reasoning, sessions, model choice, tool policy | Org EVE | a connector that speaks its contracts |
| Calling an application's API from a server | FeltKit `app.integration`; AppBoundry's network grants and credential custody | generated definitions |
| Deployment, identity, grants, revocation | AppBoundry | — |
| Interface | Stack UI components and tokens | — |
| Describing a web application from its page and requests | nothing | `shared/discovery`, `extension/page.ts`, `public/observer.js` |
| A lifecycle in which an observation has to be proven | nothing | `feltkit/{discovery,catalog,runs}.ts` |
| Turning proven operations into an application | nothing | `feltkit/blueprints.ts`, `generator/` |

No agent runtime, credential store, authorization system or integration platform was added. No Boundry repository was changed.

## The parts

```
 page (untrusted)          side panel (the person)          Everywhere (FeltKit app)         Org EVE
 observer.js  ─ requests ─▶ browser.ts ─ structure only ───▶ discovery.ts → FeltDB
 page.ts      ◀ perform ─── runner.ts  ◀ approved runs ───── runs.ts                ◀──────── eve/component.ts
              ─ outcome ──▶            ─ result, evidence ─▶ catalog.ts, workflows.ts
                                                             blueprints.ts ─ file ─▶ generator ─▶ FeltKit app ─▶ AppBoundry
```

- **`public/observer.js`** runs in the page's own world and copies `fetch` and `XMLHttpRequest` traffic to the page script.
  Chrome gives extensions no response bodies in Manifest V3 without the debugger permission, which this does not ask for.
- **`extension/page.ts`** describes the page (landmarks, headings, controls by accessible name, forms, tables), reduces each
  request to a shape, connects it to the click or form before it and to what changed after, and performs operations.
- **The side panel** is the only thing with a Boundry session. It sends structure, and runs what the server says is ready.
- **`feltkit/`** decides everything that matters: what an observation may become, who may publish, what needs approval,
  whether a run may start, and what its result proves.
- **`eve/`** is a FeltKit component: a principal of its own, which can do only what an open question allows.
- **`generator/`** writes source code. The result shares nothing with the session it came from.

## The capability model

In FeltDB, each record belonging to one workspace (`feltkit/app.ts`):

| Collection | Holds |
|---|---|
| `applications` | origin, name, navigation, stage, who found it and when |
| `pages` | path template, title, kind, structure, version |
| `entities` | name, fields and types, identifier, relationships (`account_ref` → account) |
| `operations` | effect, mechanism, input and output schema, stage, confidence, limitations, version, times |
| `evidence` | append-only: what was seen, correlated, run, refused, published, withdrawn, and by whom |
| `runs`, `workflows`, `workflowRuns` | each use, its approval, outcome and read-back |
| `asks`, `eveConnections` | questions to Org EVE |
| `blueprints` | frozen, versioned selections to generate from |

**Stages.** An application is `DISCOVERED` (it was seen), then `UNDERSTOOD` (an entity and an operation are known). An
operation is a `CANDIDATE` (seen), `VALIDATED` (run here, answer checked against its schema), `AVAILABLE` (a person with
`everywhere.publish` offered it to the workspace) or `DEPRECATED`. Only the server moves a stage, and only on evidence of
the right kind. A change in the application (a field gone, another type) moves the operation back to `CANDIDATE` with a new
version and says why. Anything additive only updates the schema.

**Mechanisms.** `http`: method, origin, path template, parameters, and how the application authenticates itself. `form`: the
page and form, by accessible names. `table`: the page and table, for what an application shows without requesting it as
data. Nothing uses coordinates. A `form` or `table` operation needs a person's browser, so it cannot be part of a deployed
application, and the panel says so.

**Execution order.** The application's own request, when it was seen; otherwise its form. A documented API with its own
credential is what a generated application uses.

## Contracts

- **Panel ↔ page**: `shared/protocol.ts`. The panel asks; a page never starts anything.
- **Everywhere ↔ Org EVE**: `eve-capabilities/1` with `eve-verify/1`, and `appport/1`. See [ORG-EVE.md](ORG-EVE.md).
- **Workflow definition**: `shared/workflow.ts`. Steps are an operation (once, or for each item of an earlier result) or a
  `match` of two lists on a key. The same code runs it in the panel and in a generated application.
- **Blueprint**: `everywhere-blueprint/1`, JSON:

```
{ format, name, title, version, createdAt,
  sources:    [{ slug, name, origin, api }],
  operations: [{ id: "<source>.<entity>.<verb>", source, title, effect, mechanism, input, output,
                 limitations, version, validatedAt, evidence: [{ kind, summary, at }] }],
  workflows:  [{ id, name, description, version, definition }] }
```

  It holds no records, no people and no credentials.

## Decisions

1. **Operations run in the person's browser, as that person.** Everywhere's server has no credential for any application
   and needs none. What the person may not do, it cannot do. A deployed application is the other case: it has its own
   credential, granted by an operator.
2. **A small step runner, not FeltKit graphs.** A step may need a browser that is closed for days, and a definition is data
   a person edits in the panel. Graphs are server code. The runner is one file, shared with generated applications.
3. **Reads run at once; every write is approved.** Method decides: anything but `GET` is a write. A `POST` that only
   searches therefore asks too. That is an inconvenience, not a risk.
4. **A lost answer is "may have happened"** and is never repeated. Read-back decides "done": Directus answers 204 when it
   updates a record that does not exist, so a success status alone proves nothing.
5. **Generated applications are source code, not configuration.** They can be read, changed, forked, tested and deployed as
   any FeltKit application. The generator records file hashes, so an update never overwrites a change.
6. **Everyone in a generated application shares its credential**, so an account alone can do nothing there until its
   operator gives it a role, and starting a run is a different permission from approving one.
