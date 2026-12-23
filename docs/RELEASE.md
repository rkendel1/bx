# Release

## Host Everywhere

On a FeltKit server:

```bash
npm run build
```

```bash
npm start
```

It needs https in production, and storage for its state directory. An AppBoundry artifact also builds:

```bash
npm run build:appboundry -- --accounts operator-sessions
```

An artifact has no Org EVE component of its own unless the host runs components, and the extension cannot sign in to an
instance behind a portal's own sign-in gate. Until that is settled (see [EVIDENCE.md](EVIDENCE.md)), host Everywhere on a
FeltKit server if the extension should reach it.

## Package the extension

An extension belongs to one Everywhere, whose address is built in:

```bash
npm run build:extension -- --instance https://everywhere.example.com
```

This writes `dist/extension` and a zip beside it. The id is fixed by `extension/identity.json` (a public key), so sessions
and permissions survive updates.

- **For a team**: distribute the zip, or force-install it by enterprise policy.
- **Chrome Web Store / Edge Add-ons**: upload the zip. The listing must justify optional access to all sites (“the person
  chooses each site”) and declare that website content is handled; [SECURITY.md](SECURITY.md) has the text. The store
  assigns its own id and key on first upload: put that public key in `extension/identity.json` afterwards.

Raise `version` in `package.json` for every upload. Not done by anything here: publishing to a store.

## A generated application

`npx everywhere generate <file> --out <dir>`, then its README. On AppBoundry its owner approves the exact artifact, and
grants each destination with an origin and a credential reference.
