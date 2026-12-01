/**
 * The fork's MCP panel at the adapter boundary: an agent session lists its MCP servers and, where
 * the agent can, reconnects or turns one on and off. Detail: fork/features/mcp-servers.md.
 */
import type { ForkMcpServer, OrchestrationV2ProviderThread } from "@t3tools/contracts";
import type * as Effect from "effect/Effect";

import type { ProviderAdapterV2Error } from "./ProviderAdapter.ts";

/** A session's MCP servers; an absent action is one the agent cannot take. */
export interface ProviderAdapterV2McpServers {
  readonly list: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
  }) => Effect.Effect<ReadonlyArray<ForkMcpServer>, ProviderAdapterV2Error>;
  readonly reconnect?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
  readonly setEnabled?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
    readonly enabled: boolean;
  }) => Effect.Effect<void, ProviderAdapterV2Error>;
}
