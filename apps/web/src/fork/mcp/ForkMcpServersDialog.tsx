/**
 * The fork's MCP panel: the MCP servers of a thread's agent session, with Reconnect, Turn on/off
 * and Sign in where the agent supports them. Turn on/off saves upstream's setting for every thread
 * and reaches the running session where the agent can. Mounted once in the chat layout.
 */
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ForkMcpServer,
  ForkMcpServerAction,
  ForkMcpServerCapabilities,
  ForkMcpServerStatus,
} from "@t3tools/contracts/forkMcpServers";
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { McpSessionSignIn } from "~/components/chat/McpSignInAction";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  closeForkMcpServers,
  forkMcpServersList,
  forkMcpServersUpdate,
  useForkMcpServersStore,
  type ForkMcpServersTarget,
} from "./forkMcpServersState";

// Claude reports every claude.ai connector; those sign in on claude.ai, not through the agent.
const CLAUDE_AI_SOURCE = "claudeai";

/** Whether the running session runs the server: absent or off means it doesn't. */
const runsServer = (servers: ReadonlyArray<ForkMcpServer>, name: string) =>
  servers.some((server) => server.name === name && server.status !== "disabled");

const STATUS_BADGE = {
  connected: "success",
  failed: "error",
  "needs-auth": "warning",
  pending: "info",
  disabled: "outline",
} as const satisfies Record<ForkMcpServerStatus, string>;

export function ForkMcpServersDialog() {
  const target = useForkMcpServersStore((state) => state.target);
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) closeForkMcpServers();
      }}
    >
      <DialogPopup>
        {target === null ? null : (
          <McpServersContent key={`${target.environmentId}:${target.threadId}`} target={target} />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function McpServersContent({ target }: { readonly target: ForkMcpServersTarget }) {
  const m = useMessages();
  const { environmentId, threadId } = target;
  const query = useEnvironmentQuery(forkMcpServersList({ environmentId, input: { threadId } }), m);
  const update = useAtomCommand(forkMcpServersUpdate, { reportFailure: false });
  const canUpdate = useAtomValue(forkMcpServersUpdate.permissionAtom(environmentId));
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const gt = useGT();
  const { refresh } = query;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a sign-in finished in the browser changes the agent's servers, so returning to the window rereads them
  useEffect(() => {
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const result = query.data;

  const act = async (server: string, action: ForkMcpServerAction) => {
    setBusy(server);
    setActionError(null);
    setNotice(null);
    const outcome = await update({ environmentId, input: { threadId, server, action } });
    if (outcome._tag === "Failure") {
      setActionError(formatEnvironmentQueryError(outcome.cause, m));
    } else if (action === "enable" && !runsServer(outcome.value.servers, server)) {
      // The row no longer says it is off, and the running session may not show it yet.
      setNotice(
        gt`${{ server }} is on for agents in T3 Code. This session loads it after it restarts.`,
      );
    }
    // Refresh first: the rows stay disabled while the reread is pending.
    query.refresh();
    setBusy(null);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          <T>MCP servers</T>
        </DialogTitle>
        <DialogDescription>
          <T>The MCP servers of this thread's agent session.</T>
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {result === null ? (
          query.error === null ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" tone="muted" />
              <T>Asking the agent for its MCP servers…</T>
            </p>
          ) : null
        ) : result.state === "no-session" ? (
          <p className="text-sm text-muted-foreground">
            <T>
              The agent isn't running in this thread. Send a message to start it, then open this
              again.
            </T>
          </p>
        ) : result.state === "unsupported" ? (
          <p className="text-sm text-muted-foreground">
            <T>This agent can't show its MCP servers in T3 Code.</T>
          </p>
        ) : result.servers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <T>This agent session has no MCP servers.</T>
          </p>
        ) : (
          <ul className="grid gap-1">
            {result.servers.map((server) => (
              <McpServerRow
                key={server.name}
                server={server}
                environmentId={environmentId}
                threadId={threadId}
                providerThreadId={result.providerThreadId}
                capabilities={result.capabilities}
                canUpdate={canUpdate}
                canToggle={canUpdate && canWriteSettings}
                busy={busy}
                refreshing={query.isPending}
                listedAt={query.dataUpdatedAt}
                onSignedIn={refresh}
                onAction={(action) => void act(server.name, action)}
              />
            ))}
          </ul>
        )}
        {notice !== null && actionError === null ? (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            {notice}
          </p>
        ) : null}
        {query.error !== null || actionError !== null ? (
          <p role="alert" className="mt-3 text-sm text-destructive-foreground">
            {actionError ?? query.error}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter variant="bare">
        <Button variant="outline" disabled={query.isPending} onClick={query.refresh}>
          {query.isPending ? <Spinner /> : <RefreshCwIcon aria-hidden />}
          <T>Refresh</T>
        </Button>
        <Button variant="outline" onClick={closeForkMcpServers}>
          <T>Close</T>
        </Button>
      </DialogFooter>
    </>
  );
}

function McpServerRow(props: {
  readonly server: ForkMcpServer;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId | null;
  readonly capabilities: ForkMcpServerCapabilities;
  readonly canUpdate: boolean;
  /** Turning a server on or off also saves a setting, so it takes the settings grant too. */
  readonly canToggle: boolean;
  readonly busy: string | null;
  readonly refreshing: boolean;
  readonly listedAt: number;
  /** Rereads the list once this server's sign-in finishes. */
  readonly onSignedIn: () => void;
  readonly onAction: (action: ForkMcpServerAction) => void;
}) {
  const { server, capabilities, canUpdate, busy } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const disabled = busy !== null || props.refreshing;
  const actionable = canUpdate && server.ownedByT3 !== true;
  const fromT3Settings = server.fromT3Settings === true;
  const fromClaudeAi = server.source === CLAUDE_AI_SOURCE;
  const off = server.offInT3 === true || server.status === "disabled";
  // T3 Code can only add "off" rules: a server off for another reason (the agent's own config, or a
  // session started while T3 had it off) comes back on only in a session the agent switches live.
  const offInAgentConfig = server.status === "disabled" && server.offInT3 !== true;
  const canSignIn = useAtomValue(
    threadEnvironment.mcpSignInStart.permissionAtom(props.environmentId),
  );
  const showsSignIn =
    canSignIn &&
    server.status === "needs-auth" &&
    !fromClaudeAi &&
    capabilities.signIn &&
    props.providerThreadId !== null;
  const canSwitch =
    props.canToggle &&
    server.ownedByT3 !== true &&
    !fromT3Settings &&
    (!offInAgentConfig || capabilities.toggle);
  const { onSignedIn } = props;
  const signedIn = useAtomValue(
    threadEnvironment.mcpSignedInAtom(props.environmentId, {
      threadId: props.threadId,
      server: server.name,
      noticeAt: props.listedAt,
    }),
  );
  const awaitingReread = signedIn && server.status === "needs-auth";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a sign-in finished here or from the chat notice; the agent's list is the source of the new state
  useEffect(() => {
    if (awaitingReread) onSignedIn();
  }, [awaitingReread, onSignedIn]);
  const statusLabel = {
    connected: gt({ context: "MCP server status" })`Connected`,
    failed: gt({ context: "MCP server status" })`Failed`,
    "needs-auth": gt({ context: "MCP server status" })`Needs sign-in`,
    pending: gt({ context: "MCP server status" })`Connecting`,
    disabled: gt({ context: "MCP server status" })`Off`,
  }[server.status];

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1 rounded-md py-2">
      <div className="grid min-w-0 flex-1 gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{server.name}</span>
          <Badge variant={STATUS_BADGE[server.status]}>{statusLabel}</Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          {server.toolCount !== undefined
            ? gt`${plural(
                { count: server.toolCount },
                {
                  one: part`${{ count: server.toolCount }} tool`,
                  other: part`${{ count: server.toolCount }} tools`,
                },
              )}`
            : null}
          {server.toolCount !== undefined && server.source !== undefined ? " · " : null}
          {fromClaudeAi ? "claude.ai" : (server.source ?? null)}
        </p>
        {server.error !== undefined ? (
          <p className="text-xs break-words text-destructive-foreground">{server.error}</p>
        ) : null}
        {fromT3Settings ? (
          <p className="text-xs text-muted-foreground">
            <T>Added in T3 Code's settings. Turn it on or off there.</T>
          </p>
        ) : server.offInT3 === true ? (
          <p className="text-xs text-muted-foreground">
            {server.status === "disabled" ? (
              <T>Off for agents in T3 Code.</T>
            ) : (
              <T>Off for agents in T3 Code. This session keeps it until it restarts.</T>
            )}
          </p>
        ) : null}
        {server.status === "needs-auth" && fromClaudeAi ? (
          <p className="text-xs text-muted-foreground">
            <T>Connect it on claude.ai, then reconnect it here.</T>
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {busy === server.name ? <Spinner size="sm" tone="muted" /> : null}
        {showsSignIn && props.providerThreadId !== null ? (
          // Upstream's inline button takes the size of the text around it.
          <span className="px-2 text-sm">
            <McpSessionSignIn
              environmentId={props.environmentId}
              target={{ threadId: props.threadId, providerThreadId: props.providerThreadId }}
              server={server.name}
            />
          </span>
        ) : null}
        {actionable && capabilities.reconnect && server.status !== "disabled" ? (
          <Button
            variant="ghost"
            size="compact"
            disabled={disabled}
            onClick={() => props.onAction("reconnect")}
          >
            <T>Reconnect</T>
          </Button>
        ) : null}
        {fromT3Settings ? (
          <Button
            variant="ghost"
            size="compact"
            onClick={() => {
              closeForkMcpServers();
              void navigate({ to: "/settings/tools" });
            }}
          >
            <T>Settings</T>
          </Button>
        ) : canSwitch ? (
          <Button
            variant="ghost"
            size="compact"
            disabled={disabled}
            aria-label={
              off
                ? gt`Turn ${{ server: server.name }} on for agents in T3 Code`
                : gt`Turn ${{ server: server.name }} off for agents in T3 Code`
            }
            onClick={() => props.onAction(off ? "enable" : "disable")}
          >
            {off ? <T>Turn on</T> : <T>Turn off</T>}
          </Button>
        ) : null}
      </div>
    </li>
  );
}
