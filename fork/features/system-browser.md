# Open in system browser

Right-click an `.html`, `.htm` or `.pdf` file in the file tree, a diff or a chat file link and pick
"Open in system browser" to open it in the default web browser of the device in front of you.
Upstream's "Open" follows the file type's handler, often an editor for `.html`, and its "Open in
integrated browser" stays inside the app.

The file opens in one of two ways, depending on where the server runs:

- **The server is this Mac** (local environment, macOS, host operate scope): the server opens the
  file itself, as `file://`, in the Mac's default browser.
- **Any other environment** (a remote server on any OS, reached directly, over SSH or through T3
  Connect): the client asks the server for a signed asset URL of the file and opens it with the
  client's own browser. It needs the filesystem read scope and a ready connection; the item is
  hidden while the environment is disconnected.

## How it is built

`apps/web/src/fork/systemBrowser.ts` decides which way applies. On the Mac it calls upstream's
`openInEditor` with `editor: "file-manager"` and `systemBrowser: true`, so there is no new RPC;
`apps/server/src/process/forkSystemBrowser.ts` asks macOS for the handler of an `https` URL and
runs `open -a <browser> <file>`. Elsewhere it mints a `draft-workspace-file` asset
(`systemBrowser.logic.ts`) with the path relative to the workspace when the file is inside it, which
is what lets the server also serve the page's styles, scripts and images from its folder, and opens
the URL with `shell.openExternal`. The upstream files that mount it are in the README's differences
table.

Every route's `httpBaseUrl` is reachable by the client's browser: a direct route is the server's
own address, T3 Connect's is the environment's tunnel hostname (the relay is not in the data
path), and an SSH route's is the desktop's forward on this machine's loopback.

## Limits

- Remote environments: the link is a bearer credential that expires after an hour, so a page left
  open stops loading new files after that and has to be opened again from the menu. HTML is served
  with a sandbox CSP (`allow-scripts allow-forms allow-popups allow-downloads`, no same origin), so
  the page has no `localStorage`, `sessionStorage` or cookies. A file outside the workspace opens
  alone, without the files next to it.
- An SSH route works only while the desktop app keeps its forward open.
- On the web client the URL opens in a new tab after a round trip to the server; a browser that
  blocks that pop-up shows the error toast instead.
- Web and desktop menus only, not on mobile.
