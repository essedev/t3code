/**
 * "Make main thread" for a side chat tab, and what the tab shows once the side chat is a thread of
 * its own. Mounted by `SideThreadPane`; the server command is `thread.side-chat.promote`.
 */
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/shell";
import { resolveLatestMergeBackRun } from "@t3tools/client-runtime/state/thread-workflows";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { useRightPanelStore } from "~/rightPanelStore";
import { useQuietThreadProjection, useQuietThreadShell } from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { buildThreadRouteParams } from "~/threadRoutes";

/** Whether a thread opened as a side chat tab has since become a thread of its own. */
export function isPromotedSideChat(
  thread: Pick<OrchestrationV2AppThread, "lineage"> | null,
): boolean {
  return (
    thread !== null &&
    thread.lineage.sideChat !== true &&
    thread.lineage.relationshipToParent !== "subagent"
  );
}

function useOpenThread(threadRef: ScopedThreadRef) {
  const navigate = useNavigate();
  return () =>
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
}

/** The header button that turns the side chat into a main thread. */
export function MakeMainThreadButton(props: {
  readonly parentRef: ScopedThreadRef;
  readonly threadRef: ScopedThreadRef;
  readonly surfaceId: string;
}) {
  const { parentRef, threadRef } = props;
  const gt = useGT();
  const shell = useQuietThreadShell(threadRef);
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const canOperate = useEnvironmentScope(parentRef.environmentId, AuthOrchestrationOperateScope);
  const supported =
    useEnvironment(parentRef.environmentId)?.serverConfig?.environment.capabilities
      .sideChatPromotion === true;
  const promoteSideChat = useAtomCommand(threadEnvironment.promoteSideChat, {
    reportFailure: false,
  });
  const openThread = useOpenThread(threadRef);
  const [promoting, setPromoting] = useState(false);
  const finishedRun = projection ? resolveLatestMergeBackRun(projection) : null;

  // The server also waits for the parent's context to reach the agent, which a /goal turn defers.
  const blockedReason = !canOperate
    ? gt`This connection cannot change threads.`
    : !supported
      ? gt`Update this environment's T3 Code server to use this.`
      : threadRuntimeIsActive(shell?.runtime)
        ? gt`Available when the side chat is idle.`
        : finishedRun === null
          ? gt`Available after a finished reply.`
          : null;

  const promote = async () => {
    if (blockedReason !== null || promoting) return;
    setPromoting(true);
    const result = await promoteSideChat({
      environmentId: parentRef.environmentId,
      input: { threadId: threadRef.threadId },
    });
    setPromoting(false);
    if (result._tag === "Success") {
      useRightPanelStore.getState().closeSurface(parentRef, props.surfaceId);
      openThread();
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not make the side chat a main thread`,
        ...(error instanceof Error ? { description: error.message } : {}),
      });
    }
  };

  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant="ghost"
          size="xs"
          aria-disabled={blockedReason !== null || promoting || undefined}
          onClick={() => void promote()}
        >
          <T>Make main thread</T>
        </Button>
      }
      label={
        blockedReason ??
        gt`Moves this side chat to the sidebar as its own thread. Deleting the main thread keeps it.`
      }
      side="bottom"
    />
  );
}

/** The tab's body once another client promoted the side chat while the tab stayed open. */
export function PromotedSideChatNotice(props: { readonly threadRef: ScopedThreadRef }) {
  const openThread = useOpenThread(props.threadRef);
  return (
    <div className="flex flex-col items-start gap-2 p-3">
      <p className="text-xs text-muted-foreground">
        <T>This side chat is now a main thread.</T>
      </p>
      <Button variant="outline" size="xs" onClick={openThread}>
        <T>Open thread</T>
      </Button>
    </div>
  );
}
