# MCP servers panel

Like Claude Code's `/mcp`: for the open thread, a dialog lists the MCP servers of its agent
session with their state (connected, failed, needs sign-in, connecting, off), the tool count, where
each server is defined and the agent's error line, and acts on a server where the agent can.

Open it with `/mcp` in the composer (it replaces a provider command of the same name) or with
"Show MCP servers" in the command palette. It reads the session that runs the thread and never
starts one: with no live session it says to send a message first. Web and desktop only.

## What each agent supports

| Agent  | List | Reconnect | Turn on/off                  | Sign in |
| ------ | ---- | --------- | ---------------------------- | ------- |
| Claude | yes  | yes       | saved, and live              | yes     |
| Codex  | yes  | no        | saved, from the next session | yes     |

Other agents have no `mcpServers` runtime: the panel says the agent can't show its servers.

- Turn on/off writes upstream's `disabledAgentMcpServers`, the same list as the "Turn off" of the
  sign-in notice and the "Found in your agents" rows of Settings → Tools, so there is one on/off
  state and it holds for every thread and every later session. Where the agent can switch the
  running session (Claude) the panel does that too; otherwise the panel says the session keeps
  the server until it restarts. Claude drops a server it was told to skip from its status, so the
  panel adds the list's servers the session doesn't report, as off. T3 Code can only add "off"
  rules, so a server off for another reason (the agent's own config) gets Turn on only where the
  session switches live. A server waiting for a sign-in keeps the sign-in action's own Turn off.
- A server that T3 Code's own settings give the agent (Settings → Tools) is switched there, not
  here: the panel marks it and links to Settings. T3 Code's own `t3-code` server has
  no actions at all.
- Claude reconnects through the SDK's live query (`reconnectMcpServer`). claude.ai connectors are
  listed, but a missing sign-in is done on claude.ai.
- Codex lists with `mcpServerStatus/list`. Its `config/mcpServer/reload` rereads every server's
  config from disk for all loaded threads and applies it on each thread's next turn: not a
  reconnect of one server, and untested against the servers T3 Code passes per thread, so the
  panel does not offer it. The app-server has no per-server toggle.
- Sign in reuses upstream's MCP sign-in (`McpSignInAction`, `McpSignInCard`). The panel rereads the list when a
  server's sign-in finishes and whenever the window regains focus, so a server turns green without
  Refresh.
- Upstream's sign-in asks for the address the browser lands on, because the agent may run on
  another machine. When it runs on this one, its own callback already finished the sign-in:
  `fork/mcp/useMcpSignInFinishedInBrowser.ts` tries a finish with a non-address on each return to
  the window, which Claude and Codex accept only when their callback already took the sign-in, and
  the dialog closes. Otherwise nothing changes and the dialog still waits for the address.

## Where

- `packages/contracts/src/forkMcpServers.ts`: the `fork.mcpServers.list` and
  `fork.mcpServers.update` payloads. Update needs the providers-manage scope, like a sign-in;
  turning a server on or off also needs settings-write, since it saves a setting.
- `packages/provider-core/src/server/forkMcpServers.ts`: the optional `mcpServers` runtime field;
  an absent action is one the agent cannot take, and the panel's capabilities follow from it.
- `apps/server/src/mcpApps/forkMcpServers.ts`: the service. It picks the thread's active provider
  thread, answers `no-session` or `unsupported` without asking the agent, gives the agent 10
  seconds to answer, marks the list against the settings, saves Turn on/off before switching the
  live session, and fails with fixed lines only, since agent failures can carry URLs or tokens.
- `apps/server/src/provider/forkMcpServers.ts`: the Claude and Codex mapping the adapters mount.
  A server's own error line reaches anyone who can read the thread, so a URL in it keeps only its
  origin and path and a key-value secret only its name. T3 Code's own server is listed without
  actions and refused if asked: turning it off would take T3's tools from the agent.
- `apps/web/src/fork/mcp/`: the dialog, its requests and the palette row.
