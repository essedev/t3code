/**
 * The fork's MCP panel at the adapter boundary: an agent session lists its MCP servers and, where
 * the agent can, reconnects or turns one on and off. Detail: fork/features/mcp-servers.md.
 */
import type { ForkMcpServer } from "@t3tools/contracts/forkMcpServers";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import type * as Effect from "effect/Effect";

import type { ProviderAdapterError } from "./ProviderAdapter.ts";

/** A session's MCP servers; an absent action is one the agent cannot take. */
export interface ProviderAdapterMcpServers {
  readonly list: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
  }) => Effect.Effect<ReadonlyArray<ForkMcpServer>, ProviderAdapterError>;
  readonly reconnect?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
  }) => Effect.Effect<void, ProviderAdapterError>;
  readonly setEnabled?: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
    readonly enabled: boolean;
  }) => Effect.Effect<void, ProviderAdapterError>;
}
