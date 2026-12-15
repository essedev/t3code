/**
 * The fork's MCP panel (`/mcp`): the MCP servers of a thread's live agent session, and the actions
 * the agent supports on them. Detail: fork/features/mcp-servers.md.
 */
import * as Schema from "effect/Schema";

import { ProviderThreadId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/** Where an MCP server stands in the agent session, in Claude Code's words. */
export const ForkMcpServerStatus = Schema.Literals([
  "connected",
  "failed",
  "needs-auth",
  "pending",
  "disabled",
]);
export type ForkMcpServerStatus = typeof ForkMcpServerStatus.Type;

/** One MCP server of the session, as its agent reports it. */
export const ForkMcpServer = Schema.Struct({
  name: Schema.String,
  status: ForkMcpServerStatus,
  /** The agent's own failure text; authored by the agent, so it stays untranslated. */
  error: Schema.optionalKey(Schema.String),
  toolCount: Schema.optionalKey(Schema.Number),
  /** Where the server is defined: a config scope (`user`, `project`), `plugin`, or `claudeai`. */
  source: Schema.optionalKey(Schema.String),
  /** T3 Code's own server: turning it off would take T3's tools from the agent, so it has no actions. */
  ownedByT3: Schema.optionalKey(Schema.Literal(true)),
  /** A server T3 Code's settings give the agent; it is turned on and off in Settings, not here. */
  fromT3Settings: Schema.optionalKey(Schema.Literal(true)),
  /**
   * One of the agent's own servers that T3 Code's agent sessions skip (`disabledAgentMcpServers`).
   * A session that started before it was turned off can still be running it.
   */
  offInT3: Schema.optionalKey(Schema.Literal(true)),
});
export type ForkMcpServer = typeof ForkMcpServer.Type;

/** The actions this agent can take on a server in its running session. */
export const ForkMcpServerCapabilities = Schema.Struct({
  reconnect: Schema.Boolean,
  /** Turning a server on or off reaches the running session; otherwise it waits for the next one. */
  toggle: Schema.Boolean,
  signIn: Schema.Boolean,
});
export type ForkMcpServerCapabilities = typeof ForkMcpServerCapabilities.Type;

/** The servers of a thread's agent session; `no-session` and `unsupported` list none. */
export const ForkMcpServersResult = Schema.Struct({
  state: Schema.Literals(["live", "no-session", "unsupported"]),
  /** The provider thread the list came from, for a sign-in started from the panel. */
  providerThreadId: Schema.NullOr(ProviderThreadId),
  capabilities: ForkMcpServerCapabilities,
  servers: Schema.Array(ForkMcpServer),
});
export type ForkMcpServersResult = typeof ForkMcpServersResult.Type;

export const ForkMcpServersListInput = Schema.Struct({ threadId: ThreadId });
export type ForkMcpServersListInput = typeof ForkMcpServersListInput.Type;

/** `enable` and `disable` save the choice in T3 Code's settings for every thread. */
export const ForkMcpServerAction = Schema.Literals(["reconnect", "enable", "disable"]);
export type ForkMcpServerAction = typeof ForkMcpServerAction.Type;

export const ForkMcpServersUpdateInput = Schema.Struct({
  threadId: ThreadId,
  server: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  action: ForkMcpServerAction,
});
export type ForkMcpServersUpdateInput = typeof ForkMcpServersUpdateInput.Type;

/** Safe to show: never carries the agent's raw failure, which can hold URLs or tokens. */
export class ForkMcpServersError extends Schema.TaggedError<ForkMcpServersError>()(
  "ForkMcpServersError",
  {
    threadId: ThreadId,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}
