# Org EVE

Everywhere asks Org EVE and offers it five capabilities. It runs no model and keeps no conversation of its own.

| Capability | |
|---|---|
| `everywhere.context.read` | The question, what the person shared, the available operations and workflows |
| `everywhere.records.read` | Run an available read, in the asker's browser |
| `everywhere.change.propose` | Put a change in front of the asker. It waits for their approval |
| `everywhere.workflow.start` | Start a saved workflow for the asker |
| `everywhere.run.read` | See how a run went |

Each call names the question it is for. The question decides whose browser, which workspace, and until when: it closes
after an hour, or when the person stops it, and allows 40 runs. Every call is verified with Org EVE before it is acted on.

## Connect it

Everywhere needs an address Org EVE can reach, over https.

1. **An owner of the workspace**: Trust → Org EVE → **Let Org EVE answer here**. It shows the workspace's id.
2. **An Org EVE administrator**: connect an application, with `https://<your-everywhere>/eve/manifest.json`. Enable the
   capabilities and allow them by policy. They are given a token and a grant.
3. **The operator of Everywhere**: set the credential, then restart.

```bash
export FELTKIT_CREDENTIAL_ORG_EVE='{"url":"https://<org-eve>","token":"…","grant":"…","workspace":"tnt_…"}'
```

Set `FELTKIT_PUBLIC_URL` to the public address when a proxy is in front. Until all three are done, Everywhere works without
Org EVE and the panel says it is not connected. One Everywhere connects one workspace to one Org EVE.

To disconnect: **Stop letting Org EVE in** ends it at once on this side, and the administrator revokes the connection on
theirs.

## Test it

`tests/e2e/eve.test.mjs` needs a command that starts an Org EVE and answers on standard output, one line each, starting
with `@@`:

| Line in | Answer |
|---|---|
| (started) | `@@{"ok":{}}` |
| `{"do":"connect","url","manifestUrl"}` | `@@{"ok":{"url","token","grant"}}` |
| `{"do":"open"}`: discover, authorize, allow and enable the capabilities | `@@{"ok":{…}}` |

```bash
ORG_EVE="<command>" ORG_EVE_DIR=/path/to/org-eve npm run test:e2e -- eve
```
