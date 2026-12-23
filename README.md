# FeltKit Everywhere

Turns a web application you already use into one that people, workflows and Org EVE can operate, without its developer
changing anything. A Chromium side panel learns what the application does while you use it. A person checks each operation
by running it. Checked operations can then be used, combined across applications, offered to Org EVE, and turned into a
standalone FeltKit application that needs no browser.

**discover → understand → validate → execute → extend → deploy**

- **Nothing is read** from a site until you allow that site, in Chrome's own prompt.
- **Seen is not verified.** An operation is a candidate until someone has run it here and what came back was checked.
- **Every change waits** for a person to approve exactly what will be sent, whoever asked for it.
- **No model is needed** for any of it. Org EVE adds questions and multi-step tasks; it never approves.

## Run it

Needs Node 26 or later, and Chromium, Chrome or Edge 114 or later.

```bash
npm install
```

```bash
npm run dev
```

```bash
npm run build:extension -- --instance http://localhost:3777
```

In `chrome://extensions`, turn on Developer mode, choose **Load unpacked** and pick `dist/extension`. Open the panel from the
toolbar, create a workspace, open an application you use, and choose **Allow this site**.

## Use it

1. **This app**: use the application normally. The panel shows what it recognises and asks Org EVE when it is connected.
2. **What it can do**: each request the application makes for you, and each form, becomes a candidate. **Check** runs it. A
   change is shown for approval first and read back after. **Make available** lets the workspace use it.
3. **Library**: save workflows across applications, and make **a new app** from checked operations.
4. **Trust**: which sites this browser may read, what happens with data, Org EVE, and the workspace's people.

To turn a downloaded blueprint into an application:

```bash
npx everywhere generate credit-limits.blueprint.json --out credit-limits
```

Its own README says how to run it, deploy it on AppBoundry, and change it.

## Test it

```bash
npm test
```

```bash
npm run test:e2e -- controlled
```

`controlled`, `directus`, `django`, `eve` and `appboundry`, or all without a name. They press Chrome's real permission
prompt, so they need Playwright with its Chromium, and Xvfb, openbox and xdotool on Linux. [docs/EVIDENCE.md](docs/EVIDENCE.md) says what each proves, what
it needs, and what has not been shown.

## Read more

| | |
|---|---|
| [Architecture](docs/ARCHITECTURE.md) | What is used from Boundry, what is new, the capability model, the contracts, the decisions |
| [Security and permissions](docs/SECURITY.md) | Browser permissions, what is stored and for how long, what a hostile page can and cannot do |
| [Org EVE](docs/ORG-EVE.md) | Connecting it, and what it may do |
| [Evidence](docs/EVIDENCE.md) | Test results, limitations, remaining work |
| [Release](docs/RELEASE.md) | Hosting, packaging and publishing the extension |
