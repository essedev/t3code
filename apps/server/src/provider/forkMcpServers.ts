/**
 * The fork's MCP panel inside the Claude and Codex adapters: each adapter hands over how to reach
 * its live session, and these turn the agent's MCP status into the panel's servers and actions.
 */
import type { McpServerStatus as ClaudeMcpServerStatus } from "@anthropic-ai/claude-agent-sdk";
import type { ForkMcpServer, ForkMcpServerStatus } from "@t3tools/contracts/forkMcpServers";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as CodexSchema from "effect-codex-app-server/schema";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

// Agents put whole stack traces in a failure; the panel shows a line, not a log.
const MAX_ERROR_LENGTH = 500;
const URL_PATTERN = /\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>]+/gi;
// Only `name: value`, `name=value` and `Bearer value` count: "authorization required" is prose.
const SECRET_PATTERN =
  /\b(token|api[_-]?key|apikey|secret|password|authorization|access[_-]?token)["']?\s*[:=]\s*["']?(?:bearer\s+)?[^\s"',;]+/gi;
const BEARER_PATTERN = /\b(bearer)\s+[^\s"',;]+/gi;

// Anyone with read access sees the list, so a URL keeps only its origin and path, and a
// key-value secret keeps only its name.
function redactError(text: string): string {
  return text
    .replace(URL_PATTERN, (match) => {
      try {
        const url = new URL(match);
        return `${url.protocol}//${url.host}${url.pathname}`;
      } catch {
        return "<url>";
      }
    })
    .replace(SECRET_PATTERN, (_match, name: string) => `${name} <redacted>`)
    .replace(BEARER_PATTERN, (_match, name: string) => `${name} <redacted>`);
}
// A cursor that never ends must not hang the panel.
const MAX_CODEX_PAGES = 20;

const capError = (error: string | null | undefined) => {
  const trimmed = error === null || error === undefined ? "" : redactError(error.trim());
  if (!trimmed) return {};
  return {
    error:
      trimmed.length > MAX_ERROR_LENGTH ? `${trimmed.slice(0, MAX_ERROR_LENGTH - 1)}…` : trimmed,
  };
};

const isSessionStopped = Schema.is(ProviderAdapter.ProviderAdapterSessionStoppedError);
const isProtocolError = Schema.is(ProviderAdapter.ProviderAdapterProtocolError);

/** Session-stopped errors pass through, so the panel can say the session ended; so do refusals. */
const protocolError = (driver: ProviderDriverKind, detail: string) => (cause: unknown) =>
  isSessionStopped(cause) || isProtocolError(cause)
    ? cause
    : new ProviderAdapter.ProviderAdapterProtocolError({ driver, detail, cause });

const ownedByT3 = (ownServers: ReadonlySet<string>, name: string) =>
  ownServers.has(name) ? { ownedByT3: true as const } : {};

/** T3 Code's own server keeps running: the agent's T3 tools depend on it. */
const refuseOwnServer = (
  driver: ProviderDriverKind,
  ownServers: ReadonlySet<string>,
  server: string,
) =>
  ownServers.has(server)
    ? Effect.fail(
        new ProviderAdapter.ProviderAdapterProtocolError({
          driver,
          detail: "T3 Code's own MCP server can't be changed from the panel.",
        }),
      )
    : Effect.void;

/** A server as Claude reports it in `mcpServerStatus`. */
export function claudeMcpServer(
  status: ClaudeMcpServerStatus,
  ownServers: ReadonlySet<string> = new Set(),
): ForkMcpServer {
  const source = status.source ?? status.scope;
  return {
    ...ownedByT3(ownServers, status.name),
    name: status.name,
    status: status.status,
    ...capError(status.error),
    ...(status.status === "connected" && status.tools !== undefined
      ? { toolCount: status.tools.length }
      : {}),
    ...(source ? { source } : {}),
  };
}

/** The part of Claude's live query the panel uses. */
interface ClaudeMcpServersQuery<E> {
  readonly mcpServerStatus: Effect.Effect<ReadonlyArray<ClaudeMcpServerStatus>, E>;
  readonly reconnectMcpServer: (server: string) => Effect.Effect<void, E>;
  readonly toggleMcpServer?: (server: string, enabled: boolean) => Effect.Effect<void, E>;
}

/** Claude lists, reconnects and turns servers on and off in the session's live query. */
export function makeClaudeMcpServers<E>(input: {
  readonly driver: ProviderDriverKind;
  readonly ownServers: ReadonlySet<string>;
  readonly liveQuery: (
    providerThread: OrchestrationV2ProviderThread,
  ) => Effect.Effect<
    { readonly query: ClaudeMcpServersQuery<E> },
    ProviderAdapter.ProviderAdapterSessionStoppedError
  >;
}): ProviderAdapter.ProviderAdapterMcpServers {
  const { driver, liveQuery, ownServers } = input;
  return {
    list: Effect.fn("ClaudeAdapter.mcpServers.list")(
      function* ({ providerThread }) {
        const { query } = yield* liveQuery(providerThread);
        return (yield* query.mcpServerStatus).map((status) => claudeMcpServer(status, ownServers));
      },
      Effect.mapError(protocolError(driver, "Failed to list Claude MCP servers.")),
    ),
    reconnect: Effect.fn("ClaudeAdapter.mcpServers.reconnect")(
      function* ({ providerThread, server }) {
        yield* refuseOwnServer(driver, ownServers, server);
        const { query } = yield* liveQuery(providerThread);
        yield* query.reconnectMcpServer(server);
      },
      Effect.mapError(protocolError(driver, "Failed to reconnect a Claude MCP server.")),
    ),
    setEnabled: Effect.fn("ClaudeAdapter.mcpServers.setEnabled")(
      function* ({ providerThread, server, enabled }) {
        yield* refuseOwnServer(driver, ownServers, server);
        const { query } = yield* liveQuery(providerThread);
        if (query.toggleMcpServer === undefined) {
          return yield* new ProviderAdapter.ProviderAdapterProtocolError({
            driver,
            detail: "This Claude session can't turn MCP servers on or off.",
          });
        }
        yield* query.toggleMcpServer(server, enabled);
      },
      Effect.mapError(protocolError(driver, "Failed to turn a Claude MCP server on or off.")),
    ),
  };
}

type CodexMcpServerStatus = CodexSchema.V2ListMcpServerStatusResponse["data"][number];

function codexStatus(entry: CodexMcpServerStatus): ForkMcpServerStatus {
  switch (entry.runtimeStatus) {
    case "connected":
      return "connected";
    case "notStarted":
    case "starting":
      return "pending";
    case "authenticationRequired":
      return "needs-auth";
    case "failed":
    case "cancelled":
      return "failed";
    case "disabled":
      return "disabled";
    default:
      // Older Codex builds, and a thread whose configuration changed, report no runtime status.
      if (entry.authStatus === "notLoggedIn") return "needs-auth";
      if (entry.toolsError) return "failed";
      return Object.keys(entry.tools).length > 0 ? "connected" : "pending";
  }
}

/** A server as Codex reports it in `mcpServerStatus/list`. */
export function codexMcpServer(
  entry: CodexMcpServerStatus,
  ownServers: ReadonlySet<string> = new Set(),
): ForkMcpServer {
  const status = codexStatus(entry);
  return {
    ...ownedByT3(ownServers, entry.name),
    name: entry.name,
    status,
    ...capError(entry.toolsError),
    ...(status === "connected" ? { toolCount: Object.keys(entry.tools).length } : {}),
    ...(entry.pluginId ? { source: "plugin" } : {}),
  };
}

/**
 * Codex only lists: `config/mcpServer/reload` rereads every server from disk for all loaded threads
 * and applies it on each one's next turn, which is no reconnect of one server, and the app-server
 * has no per-server toggle. See fork/features/mcp-servers.md.
 */
export function makeCodexMcpServers<E>(input: {
  readonly driver: ProviderDriverKind;
  readonly ownServers: ReadonlySet<string>;
  readonly listPage: (
    providerThread: OrchestrationV2ProviderThread,
    cursor: string | null,
  ) => Effect.Effect<CodexSchema.V2ListMcpServerStatusResponse, E>;
}): ProviderAdapter.ProviderAdapterMcpServers {
  const { driver, listPage, ownServers } = input;
  return {
    list: Effect.fn("CodexAdapter.mcpServers.list")(
      function* ({ providerThread }) {
        const servers: Array<ForkMcpServer> = [];
        let cursor: string | null = null;
        for (let page = 0; page < MAX_CODEX_PAGES; page += 1) {
          const response: CodexSchema.V2ListMcpServerStatusResponse = yield* listPage(
            providerThread,
            cursor,
          );
          servers.push(...response.data.map((entry) => codexMcpServer(entry, ownServers)));
          cursor = response.nextCursor ?? null;
          if (cursor === null) break;
        }
        return servers;
      },
      Effect.mapError(protocolError(driver, "Failed to list Codex MCP servers.")),
    ),
  };
}
