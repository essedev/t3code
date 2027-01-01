/**
 * Requests and open state of the fork's MCP panel. The panel opens from `/mcp` in the composer and
 * from the command palette, and is mounted once in the chat layout.
 */
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { create } from "zustand";

import { connectionAtomRuntime } from "~/connection/runtime";

/** A thread's MCP servers; every open of the panel asks the agent again. */
export const forkMcpServersList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:fork:mcp-servers:list",
  tag: WS_METHODS.forkMcpServersList,
  staleTimeMs: 0,
  idleTtlMs: 60_000,
});

export const forkMcpServersUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:fork:mcp-servers:update",
  tag: WS_METHODS.forkMcpServersUpdate,
});

/** The thread whose MCP servers the panel shows. */
export interface ForkMcpServersTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

export const useForkMcpServersStore = create<{ readonly target: ForkMcpServersTarget | null }>(
  () => ({ target: null }),
);

export function openForkMcpServers(target: ForkMcpServersTarget): void {
  useForkMcpServersStore.setState({ target });
}

export function closeForkMcpServers(): void {
  useForkMcpServersStore.setState({ target: null });
}
