/**
 * The fork's "Open in system browser" action, for the file tree menu and chat file links. A server
 * on the user's own Mac opens the file itself; any other environment signs an asset URL that this
 * device's browser opens, which every route reaches: T3 Connect's address is the tunnel, not the
 * relay, and SSH's is the desktop's forward on this machine's loopback.
 */
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  executeAtomQuery,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { canUseMarkdownFileShellActions } from "~/components/chat/MarkdownFileLink.logic";
import { m } from "~/i18n/messages";
import { readLocalApi } from "~/localApi";
import { toastManager } from "~/components/ui/toast";
import { useRemoteOpenResolution } from "~/remoteOpen";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { assetEnvironment } from "~/state/assets";
import { serverEnvironment } from "~/state/server";
import { environmentSession, readPreparedConnection, useEnvironmentScope } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";

import { systemBrowserAssetResource } from "./systemBrowser.logic";

/** Menu label of the action, the same in every menu; resolve it with `m()` or `useMessages()`. */
export const OPEN_IN_SYSTEM_BROWSER_LABEL = msg("Open in system browser");

// Derived to booleans so every chat message does not re-render on each config or connection change.
const macEnvironmentAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) => {
    const config = get(serverEnvironment.configValueAtom(environmentId));
    return (
      config?.environment.platform.os === "darwin" &&
      config.availableEditors.includes("file-manager")
    );
  }).pipe(Atom.withLabel("fork-system-browser-mac-environment")),
);

const connectedEnvironmentAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make(
    (get) =>
      environmentId !== null &&
      Option.isSome(get(environmentSession.preparedConnectionValueAtom(environmentId))),
  ).pipe(Atom.withLabel("fork-system-browser-connected-environment")),
);

async function openAssetUrl(
  environmentId: EnvironmentId,
  absolutePath: string,
  workspaceRoot: string | undefined,
): Promise<void> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    assetEnvironment.createUrl({
      environmentId,
      input: { resource: systemBrowserAssetResource(absolutePath, workspaceRoot) },
    }),
    { label: "fork system browser asset", reportFailure: false, refresh: true },
  );
  if (isAtomCommandInterrupted(result)) return;
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  // Read after minting: a reconnect while it ran may have moved the environment's address.
  const httpBaseUrl = readPreparedConnection(environmentId)?.httpBaseUrl;
  if (!httpBaseUrl) throw new Error(m(msg("Reconnect to the environment and try again.")));
  const url = resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
  if (url === null) throw new Error(m(msg("The file could not be loaded. Try again.")));
  const api = readLocalApi();
  if (!api) throw new Error(m(msg("Link opening is unavailable.")));
  await api.shell.openExternal(url);
}

/** Whether this client can use the action, and the action itself with its failure toast. */
export function useSystemBrowser(environmentId: EnvironmentId | null) {
  const isMac = useAtomValue(macEnvironmentAtom(environmentId));
  const isConnected = useAtomValue(connectedEnvironmentAtom(environmentId));
  const canOperateHost = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const remoteOpen = useRemoteOpenResolution(environmentId);
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });

  const opensOnHost =
    isMac &&
    canOperateHost &&
    canUseMarkdownFileShellActions(environmentId, remoteOpen.state.mode, remoteOpen.isResolved);

  const open = async (
    resolveAbsolutePath: () => string | Promise<string>,
    workspaceRoot: string | undefined,
  ): Promise<void> => {
    if (environmentId === null) return;
    const showFailure = (cause: unknown) =>
      toastManager.add({
        type: "error",
        title: m(msg("Could not open in system browser")),
        description: thrownErrorMessage(cause, m) ?? m(msg("An error occurred.")),
      });
    try {
      const absolutePath = await resolveAbsolutePath();
      if (!opensOnHost) {
        await openAssetUrl(environmentId, absolutePath, workspaceRoot);
        return;
      }
      const result = await openInEditor({
        environmentId,
        input: { cwd: absolutePath, editor: "file-manager", systemBrowser: true },
      });
      if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
      showFailure(squashAtomCommandFailure(result));
    } catch (cause) {
      showFailure(cause);
    }
  };

  return {
    available: opensOnHost || (canReadFiles && isConnected),
    open,
  };
}
