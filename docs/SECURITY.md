# Security and permissions

## What the extension asks for

| Permission | When | Why |
|---|---|---|
| `sidePanel` | install | The panel |
| `storage` | install | Its session and settings |
| `scripting` | install | Put the page script into sites you allowed. Alone it reaches no site |
| `activeTab` | install | Know which site you are on when you open the panel |
| Your Everywhere's own address | install | Talk to it |
| One site | when you choose **Allow this site** | Read that application and act in it |

No `cookies`, `webRequest`, `debugger`, `history`, `tabs` or access to all sites. **Trust** lists the sites and revokes them;
revoking stops reading and running at once. Chrome's site permissions ignore the port, so allowing `localhost:3000` also
allows `localhost:4000`.

## What leaves the page

| | Sent to Everywhere |
|---|---|
| While you browse an allowed site | Names and types: fields, paths with ids replaced, form and table headings. Never values, record names or bodies |
| When you run something | The input you approved and the result, with sensitive fields removed |
| When you ask Org EVE | The question, and the page's visible content if **Share what this page shows** is on (it is on by default) |
| Never | Passwords, cookies, tokens, `Authorization` headers, sign-in pages and requests, payment-card and similar fields, hidden form fields, sites you did not allow |

Redaction is by field name and by the form of the value (`shared/discovery/redact.ts`), in the page and again on the server.
It is a filter, not a proof: a secret under an unusual name in a result you asked for could be kept with that result.

**Retention.** Results and what a question shared are emptied after 24 hours. Kept: the model, evidence in words, and each
run's input, because that is the record of what a person approved. Whether an application is a cookie or token session is
noted; the value is not.

## Who may do what

| Role | |
|---|---|
| `viewer` | See the model and results |
| `member` | Also discover, check, run, and approve their own runs |
| `admin` | Also publish, withdraw and make blueprints |
| `owner` | Everything, including letting Org EVE in |

- A workspace sees nothing of another's. FeltDB scopes every record; the end-to-end test tries it.
- A run belongs to one person and can be approved, claimed and settled only by them, in their browser.
- Seeing a request grants nothing. It produces a candidate, which cannot be used by a workflow, by Org EVE or in a blueprint.

## A hostile page

Everything a page or an API says is data.

- **It cannot start anything.** The page script answers the panel and has no session of its own. The side panel is a
  separate origin.
- **It cannot widen itself.** An operation runs only on its own origin, with a path built from its template; an id with `/`
  or `..` is encoded or refused.
- **It cannot approve.** Approval exists only in the panel, needs the person's session, and shows the exact input.
- **It cannot instruct Org EVE with authority.** Page content reaches it only under `untrusted`, apart from the question.
  And if a model is misled, it still has only this question's five capabilities, only published operations, and no way to
  approve. That boundary does not depend on the model.
- **It can lie about itself.** A page can show or answer anything, so discovery may record nonsense about that application.
  That is why a person checks an operation, and why evidence says what was seen and not what is true.

## Known limits

- When a kept-alive connection drops before any answer, Chrome itself may send a request again. An application without
  idempotency could then act twice on one approval. No extension can prevent this.
- A generated application acts with one credential for all its users. Give it a token with only the access it needs.
- `observer.js` runs in the page's world, where the page could notice it or change what it sees.
