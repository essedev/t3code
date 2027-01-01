/** The command palette row that opens the fork's MCP panel for the open thread. */
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { ServerIcon } from "lucide-react";

import { type CommandPaletteActionItem, ITEM_ICON_CLASS } from "~/components/CommandPalette.logic";

import { openForkMcpServers } from "./forkMcpServersState";

export function useForkMcpServersPaletteItem(
  thread: { readonly environmentId: EnvironmentId; readonly id: ThreadId } | null | undefined,
): CommandPaletteActionItem | null {
  const gt = useGT();
  if (thread == null) return null;
  const target = { environmentId: thread.environmentId, threadId: thread.id };
  return {
    kind: "action",
    value: "action:fork-mcp-servers",
    searchTerms: ["mcp", "servers", "tools", "reconnect", "connectors", "/mcp"],
    title: gt`Show MCP servers`,
    icon: <ServerIcon className={ITEM_ICON_CLASS} />,
    run: async () => openForkMcpServers(target),
  };
}
