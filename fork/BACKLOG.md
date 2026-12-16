# Fork backlog

Open work nobody is about to do, by area and in no order. A roadmap item is picked from here; an
item leaves when it is done or dropped.

## Release

- **Automated upstream follow.** A GitHub Action on the fork that notices a new upstream stable
  tag, rebases `fork` and runs the release when the rebase is clean. Needs the signing identity in
  repository secrets and a macOS runner; worth it only if rebases stay conflict-free.

## Code health

- **React Compiler bails out of `ThreadTabStrip`.** `vp run check:changed` fails on
  `apps/web/src/fork/workspaces/ThreadTabStrip.tsx:210` ("Cannot access refs during render" on
  `tabDrag.sensors`), from the tab drag onto workspaces (`2fa4433a1a`, shipped in 0.1.17-fork.1).
  The component works but is not compiled; `release.sh` does not run that check, so it slipped
  through.
