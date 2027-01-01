import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  closestCenter,
  DndContext,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToHorizontalAxis } from "@dnd-kit/modifiers";
import { horizontalListSortingStrategy, SortableContext, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlarmClockIcon, CheckIcon, ChevronDownIcon, PinIcon, SquarePenIcon } from "lucide-react";
import { msg, T, useGT } from "gt-react";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";

import { deadlineAfter } from "@t3tools/client-runtime/clock";

import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag,
} from "../../components/chat/threadContextDrag";
import { requestCustomSnooze } from "../../components/customSnoozeDialogStore";
import { SidebarPointerSensor } from "../../components/Sidebar.pointer";
import { pickSnoozePreset, resolveSnoozePresets } from "../../components/Sidebar.snooze";
import { Button } from "../../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../components/ui/popover";
import { toastManager } from "../../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../components/ui/tooltip";
import { isCommandPaletteOpen } from "../../commandPaletteBus";
import { useThreadHasUnsentDraft } from "../../composerDraftStore";
import { isElectron } from "../../env";
import { useClientSettings } from "../../hooks/useSettings";
import { useThreadActionMenu } from "../../hooks/useThreadActionMenu";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useThreadActions } from "../../hooks/useThreadActions";
import { resolveShortcutCommand, threadTraversalDirectionFromCommand } from "../../keybindings";
import { readLocalApi } from "../../localApi";
import { cn } from "../../lib/utils";
import { isTerminalFocused, subscribeToTerminalFocusChanges } from "../../lib/terminalFocus";
import { isModelPickerOpen } from "../../modelPickerVisibility";
import { registerSettleAndAdvance } from "../../settleAndAdvance";
import { useEnvironmentScope } from "../../state/session";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { threadEnvironment } from "../../state/threads";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../../state/threadWorkspace";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../../terminalUiStateStore";
import { useForkSettings } from "../forkSettings";
import { LocalTabPicker } from "./TabPicker";
import { DraftIndicator, ShortcutHint, StatusIcon } from "./WorkspaceParts";
import { THREAD_JUMP_HINT_SHOW_DELAY_MS } from "../../components/Sidebar.logic";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { isMacPlatform } from "../../lib/utils";
import { useShortcutModifierState } from "../../shortcutModifierState";
import {
  reportThreadAction,
  useWorkspaceLayoutEditor,
  useWorkspaceNavigation,
  useWorkspaceSidebarModel,
} from "./useWorkspaces";
import {
  findWorkspaceKey,
  reorderTabs,
  stepThrough,
  tabAfterClosing,
  tabMoveDestination,
  WORKSPACE_DROP_ATTRIBUTE,
  workspaceAfterClosing,
  type Workspace,
  type WorkspaceTab,
} from "./workspaces.logic";

const TAB_DRAG_MODIFIERS = [restrictToHorizontalAxis, restrictToFirstScrollableAncestor];
const LEAVE_INTENT_TTL_MS = 10_000;
const MOVE_OVER_ATTRIBUTE = "data-thread-move-over";
const noop = () => {};

// Read only from handlers and effects; the purity lint cannot tell those from render.
function nowMs(): number {
  return Date.now();
}

/**
 * The open threads of the current workspace as tabs, under the chat header. Renders nothing
 * unless the workspace sidebar is on (Settings > Fork).
 */
export function ThreadTabStrip(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly isServerThread: boolean;
}) {
  const { workspaceSidebarEnabled } = useForkSettings();
  if (!workspaceSidebarEnabled) return null;
  return <ThreadTabStripContent {...props} />;
}

function ThreadTabStripContent(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly isServerThread: boolean;
}) {
  const gt = useGT();
  const model = useWorkspaceSidebarModel();
  const { openThread, newThreadIn, openWorkspace } = useWorkspaceNavigation();
  const { settleThread } = useThreadActions();
  const { saveTabOrder } = useWorkspaceLayoutEditor();
  const [parkedOpen, setParkedOpen] = useState(false);
  const workspaceKey = findWorkspaceKey(
    model.workspaces.map((workspace) => workspace.project),
    { environmentId: props.environmentId, projectId: props.projectId },
  );
  const workspace = workspaceKey === null ? null : (model.workspaceByKey.get(workspaceKey) ?? null);
  const activeKey = props.isServerThread
    ? scopedThreadKey(scopeThreadRef(props.environmentId, props.threadId))
    : null;
  const openTabs = workspace?.openTabs ?? [];
  const parkedTabs = [...(workspace?.snoozedTabs ?? []), ...(workspace?.settledTabs ?? [])];
  // A snoozed or settled thread opened from a list shows as an extra tab until it is left.
  const peekTab =
    activeKey !== null && !openTabs.some((tab) => tab.key === activeKey)
      ? (parkedTabs.find((tab) => tab.key === activeKey) ?? null)
      : null;
  const tabs = peekTab ? [...openTabs, peekTab] : openTabs;

  const stripRef = useRef<HTMLDivElement>(null);
  const tabDrag = useTabDragOutOfStrip(stripRef, workspace);

  useThreadTabShortcuts({ tabs, activeKey, routeRef: props, onOpen: openThread });
  const modifiers = useShortcutModifierState();
  const terminalFocus = useSyncExternalStore(subscribeToTerminalFocusChanges, isTerminalFocused);
  const showTabHints = useHeldFor(
    modifiers.altKey &&
      !modifiers.metaKey &&
      !modifiers.ctrlKey &&
      !modifiers.shiftKey &&
      !terminalFocus,
  );
  const optionLabel = isMacPlatform(navigator.platform) ? "\u2325" : "Alt+";

  // Closing the shown tab moves to its neighbour like a browser, once the thread has left the
  // strip: a failed action stays put, and an auto-settle nobody asked for never moves the user.
  const leaving = useRef<{
    readonly key: string;
    readonly next: WorkspaceTab | null;
    readonly at: number;
  } | null>(null);
  const expectLeave = (key: string) => {
    if (key === activeKey) {
      leaving.current = { key, next: tabAfterClosing(openTabs, key), at: nowMs() };
    }
  };
  // The last tab closing closes the workspace too, as in Relay: on to the next one in the
  // sidebar. A pinned workspace stays listed, so it gets a new thread instead.
  const leaveTo = (next: WorkspaceTab | null) => {
    if (next) return openThread(next.thread);
    if (!workspace) return;
    const following = workspace.project.pinned ? null : workspaceAfterClosing(model, workspace.key);
    if (following) openWorkspace(following);
    else newThreadIn(workspace.project);
  };
  const peekKey = peekTab?.key ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigates once the closed tab's thread has actually left the strip, which the server confirms asynchronously
  useEffect(() => {
    const intent = leaving.current;
    if (intent === null) return;
    if (intent.key !== activeKey || nowMs() - intent.at > LEAVE_INTENT_TTL_MS) {
      leaving.current = null;
      return;
    }
    if (peekKey !== intent.key) return;
    leaving.current = null;
    leaveTo(intent.next);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the settle-and-advance handler the composer and shortcuts call, with the current tab order
  useEffect(
    () =>
      registerSettleAndAdvance((threadRef) => {
        const key = scopedThreadKey(threadRef);
        const known = tabs.some((tab) => tab.key === key);
        void reportThreadAction(msg("Failed to settle thread"), () => settleThread(threadRef));
        if (known) leaveTo(tabAfterClosing(openTabs, key));
      }),
    [tabs, openTabs, settleThread, leaveTo],
  );

  if (workspace === null) return null;
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over) return;
    const order = reorderTabs(openTabs, String(active.id), String(over.id));
    if (order) saveTabOrder(workspace.key, order);
  };
  return (
    <div
      ref={stripRef}
      data-thread-tab-strip
      className="flex h-8 shrink-0 items-start gap-1 border-b border-border px-2 sm:px-3"
    >
      <div
        role="tablist"
        aria-label={gt`Threads in ${{ name: workspace.project.displayName }}`}
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        <DndContext
          sensors={tabDrag.sensors}
          collisionDetection={closestCenter}
          modifiers={TAB_DRAG_MODIFIERS}
          onDragStart={tabDrag.onDragStart}
          onDragEnd={onDragEnd}
        >
          <SortableContext
            items={openTabs.map((tab) => tab.key)}
            strategy={horizontalListSortingStrategy}
          >
            {tabs.map((tab, index) => (
              <ThreadTab
                key={tab.key}
                tab={tab}
                shortcutHint={showTabHints && index < 9 ? `${optionLabel}${index + 1}` : null}
                active={tab.key === activeKey}
                sortable={tab !== peekTab}
                onOpen={() => openThread(tab.thread)}
                onWillClose={() => expectLeave(tab.key)}
              />
            ))}
          </SortableContext>
        </DndContext>
        {props.isServerThread ? null : (
          <div
            role="tab"
            aria-selected
            className="flex h-7 max-w-48 min-w-24 shrink-0 items-center gap-1.5 rounded-md bg-accent px-2.5 text-sm text-foreground"
          >
            <SquarePenIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">
              <T>New thread</T>
            </span>
          </div>
        )}
      </div>
      <div className="flex h-7 shrink-0 items-center gap-1">
        {parkedTabs.length > 0 ? (
          <Popover open={parkedOpen} onOpenChange={setParkedOpen}>
            <PopoverTrigger
              render={
                <Button
                  size="compact"
                  variant="ghost-muted"
                  aria-label={gt`${{ count: parkedTabs.length }} snoozed and settled threads`}
                />
              }
            >
              +{parkedTabs.length}
              <ChevronDownIcon aria-hidden />
            </PopoverTrigger>
            <PopoverPopup side="bottom" align="end" padding="none">
              <div className="w-[30rem] max-w-[calc(100vw-2rem)]">
                <LocalTabPicker
                  label={gt`Parked threads in ${{ name: workspace.project.displayName }}`}
                  sections={[
                    { kind: "snoozed", label: gt`Snoozed`, tabs: workspace.snoozedTabs },
                    { kind: "settled", label: gt`Settled`, tabs: workspace.settledTabs },
                  ]}
                  placeholder={gt`Search snoozed and settled threads…`}
                  emptyLabel={gt`No snoozed or settled threads.`}
                  onOpened={() => setParkedOpen(false)}
                />
              </div>
            </PopoverPopup>
          </Popover>
        ) : null}
        <StripIconButton
          label={gt`New thread in ${{ name: workspace.project.displayName }}`}
          onClick={() => newThreadIn(workspace.project)}
        >
          <SquarePenIcon />
        </StripIconButton>
      </div>
    </div>
  );
}

/**
 * Tab dragging past the strip, as upstream's sidebar does with a thread: onto a sidebar workspace
 * it opens Move to project with that project picked, elsewhere it drops the thread as context
 * (the composer). Inside the strip the drag reorders the tabs.
 */
function useTabDragOutOfStrip(
  stripRef: RefObject<HTMLDivElement | null>,
  workspace: Workspace | null,
) {
  const gt = useGT();
  const model = useWorkspaceSidebarModel();
  const dragged = useRef<WorkspaceTab | null>(null);
  const moveOverRow = useRef<HTMLElement | null>(null);

  const showMoveTarget = (row: HTMLElement | null) => {
    if (moveOverRow.current === row) return;
    moveOverRow.current?.removeAttribute(MOVE_OVER_ATTRIBUTE);
    row?.setAttribute(MOVE_OVER_ATTRIBUTE, "");
    moveOverRow.current = row;
  };
  const insideStrip = (point: { x: number; y: number }) => {
    const bounds = stripRef.current?.getBoundingClientRect();
    return (
      bounds !== undefined &&
      point.x >= bounds.left &&
      point.x <= bounds.right &&
      point.y >= bounds.top &&
      point.y <= bounds.bottom
    );
  };
  const resolveMove = (thread: WorkspaceTab["thread"], point: { x: number; y: number }) => {
    if (!canMoveThreadWorkspace(thread) || !threadRuntimeCanArchive(thread.runtime)) return null;
    const row = document
      .elementFromPoint(point.x, point.y)
      ?.closest<HTMLElement>(`[${WORKSPACE_DROP_ATTRIBUTE}]`);
    const target = row
      ? model.workspaceByKey.get(row.getAttribute(WORKSPACE_DROP_ATTRIBUTE) ?? "")
      : undefined;
    const projectId = target ? tabMoveDestination(target.project, thread) : null;
    return row && projectId !== null ? { row, projectId } : null;
  };

  const onMove = useStableCallback((point: { x: number; y: number }) => {
    const thread = dragged.current?.thread;
    if (!thread || insideStrip(point)) {
      showMoveTarget(null);
      endThreadContextDrag();
      return false;
    }
    showMoveTarget(resolveMove(thread, point)?.row ?? null);
    moveThreadContextDrag(point, { title: thread.title.trim() || gt`Thread`, count: 1 });
    return true;
  });
  const onDrop = useStableCallback((point: { x: number; y: number }) => {
    const thread = dragged.current?.thread;
    if (!thread || insideStrip(point)) return false;
    const threadRef = scopeThreadRef(thread.environmentId, thread.id);
    const move = resolveMove(thread, point);
    if (move) openThreadWorkspaceDialog(threadRef, "project", move.projectId);
    else dropThreadContext(point, [{ ...threadRef, title: thread.title }]);
    return true;
  });
  const onFinish = useStableCallback(() => {
    dragged.current = null;
    showMoveTarget(null);
    endThreadContextDrag();
  });
  const sensors = useSensors(
    useSensor(SidebarPointerSensor, { distance: 6, onAttach: noop, onFinish, onMove, onDrop }),
  );
  const onDragStart = useStableCallback(({ active }: DragStartEvent) => {
    const key = String(active.id);
    dragged.current = workspace?.openTabs.find((tab) => tab.key === key) ?? null;
  });
  return { sensors, onDragStart };
}

function StripIconButton(props: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={props.label}
            onClick={(event) => {
              event.stopPropagation();
              props.onClick();
            }}
            {...(props.className ? { className: props.className } : {})}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup>{props.label}</TooltipPopup>
    </Tooltip>
  );
}

function ThreadTab(props: {
  readonly tab: WorkspaceTab;
  readonly active: boolean;
  /** False for the peeked snoozed or settled tab, which has no place in the order. */
  readonly sortable: boolean;
  /** The `Option+N` label shown while Option is held. */
  readonly shortcutHint: string | null;
  readonly onOpen: () => void;
  /** Called before an action that may take the tab out of the strip. */
  readonly onWillClose: () => void;
}) {
  const gt = useGT();
  const { tab, active } = props;
  const thread = tab.thread;
  const threadRef = scopeThreadRef(thread.environmentId, thread.id);
  const [renaming, setRenaming] = useState(false);
  const hasUnsentDraft = useThreadHasUnsentDraft(threadRef) && !active;
  const tabRef = useRef<HTMLDivElement>(null);
  const { listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: tab.key,
    disabled: !props.sortable || renaming,
  });
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { settleThread, snoozeThread } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const canOperate = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const { openMenu } = useThreadActionMenu({
    threadRef,
    projectCwd: thread.worktreePath,
    onStartRename: () => setRenaming(true),
    canShareWithGuest: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the selected tab in view when the route changes it
  useEffect(() => {
    if (active) tabRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  const commitRename = (value: string) => {
    setRenaming(false);
    const title = value.trim();
    if (title === "") {
      toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
      return;
    }
    if (title === thread.title || !canOperate) return;
    void reportThreadAction(msg("Failed to rename thread"), () =>
      updateThreadMetadata({
        environmentId: thread.environmentId,
        input: { threadId: thread.id, title },
      }),
    );
  };

  const openSnoozeMenu = async (position: { x: number; y: number }) => {
    const api = readLocalApi();
    if (!api) return;
    const presets = resolveSnoozePresets(new Date(), timestampFormat, thread.environmentId);
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          ...presets.map((preset) => ({ id: preset.id, label: preset.label })),
          { id: "custom", label: gt`Custom…`, separatorBefore: true },
        ],
        position,
      ),
    );
    if (clicked._tag === "Failure" || clicked.value === null) return;
    const preset =
      clicked.value === "custom"
        ? await requestCustomSnooze()
        : pickSnoozePreset(presets, clicked.value, timestampFormat, thread.environmentId);
    if (!preset) return;
    props.onWillClose();
    await reportThreadAction(msg("Failed to snooze thread"), () =>
      snoozeThread(threadRef, preset.snoozedUntil),
    );
  };

  return (
    <div
      ref={(node) => {
        tabRef.current = node;
        setNodeRef(node);
      }}
      {...listeners}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      onClick={() => {
        if (!renaming) props.onOpen();
      }}
      onDoubleClick={() => {
        if (canOperate) setRenaming(true);
      }}
      onAuxClick={(event) => {
        // Middle click settles, like closing a browser tab.
        if (event.button !== 1 || !canOperate) return;
        event.preventDefault();
        props.onWillClose();
        void reportThreadAction(msg("Failed to settle thread"), () => settleThread(threadRef));
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !renaming) props.onOpen();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        props.onWillClose();
        openMenu({ x: event.clientX, y: event.clientY });
      }}
      className={cn(
        isDragging && "z-10 shadow-sm",
        "group/tab relative flex h-7 max-w-52 min-w-28 flex-[0_1_13rem] cursor-pointer items-center gap-1.5 rounded-md pr-1 pl-2.5 text-sm outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        active
          ? "bg-accent text-foreground"
          : tab.section === "snoozed" || tab.section === "settled"
            ? "text-muted-foreground italic hover:bg-accent/60"
            : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
      )}
    >
      {thread.pinnedAt != null ? (
        <PinIcon aria-label={gt`Pinned`} className="size-3 shrink-0 text-muted-foreground" />
      ) : null}
      <StatusIcon status={tab.status} />
      {hasUnsentDraft ? <DraftIndicator /> : null}
      {renaming ? (
        <input
          autoFocus
          aria-label={gt`Thread title`}
          defaultValue={thread.title}
          onClick={(event) => event.stopPropagation()}
          onFocus={(event) => event.currentTarget.select()}
          onBlur={(event) => commitRename(event.currentTarget.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key === "Escape") setRenaming(false);
          }}
          className="h-6 min-w-0 flex-1 rounded-sm bg-background px-1 text-sm text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        />
      ) : (
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
      )}
      {canOperate && !renaming && tab.section !== "settled" ? (
        <span
          className={cn(
            "flex shrink-0 items-center opacity-0 group-hover/tab:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100",
            active && "opacity-100",
          )}
        >
          {tab.section !== "snoozed" ? (
            <StripIconButton
              label={gt`Snooze`}
              onClick={() => {
                const rect = tabRef.current?.getBoundingClientRect();
                void openSnoozeMenu({ x: rect?.left ?? 0, y: rect?.bottom ?? 0 });
              }}
            >
              <AlarmClockIcon />
            </StripIconButton>
          ) : null}
          <StripIconButton
            label={gt`Settle`}
            onClick={() => {
              props.onWillClose();
              void reportThreadAction(msg("Failed to settle thread"), () =>
                settleThread(threadRef),
              );
            }}
          >
            <CheckIcon />
          </StripIconButton>
        </span>
      ) : null}
      {props.shortcutHint ? <ShortcutHint label={props.shortcutHint} /> : null}
    </div>
  );
}

/**
 * Tab shortcuts: upstream's previous and next thread, and Relay's `Option+1..9` and
 * `Ctrl+Tab` / `Ctrl+Shift+Tab`, all over the workspace's tabs. `Cmd+1..9` picks a workspace
 * (WorkspaceSidebar).
 */
function useThreadTabShortcuts(input: {
  readonly tabs: readonly WorkspaceTab[];
  readonly activeKey: string | null;
  readonly routeRef: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };
  readonly onOpen: (thread: WorkspaceTab["thread"]) => void;
}) {
  const { tabs, activeKey, onOpen } = input;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const terminalOpen = useTerminalUiStateStore(
    (state) =>
      selectThreadTerminalUiState(
        state.terminalUiStateByThreadKey,
        scopeThreadRef(input.routeRef.environmentId, input.routeRef.threadId),
      ).terminalOpen,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for the tab shortcuts with the current tab order
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
        return;
      }
      const open = (tab: WorkspaceTab | null | undefined) => {
        if (!tab) return;
        event.preventDefault();
        event.stopPropagation();
        onOpen(tab.thread);
      };
      // Option+digit composes a character on macOS, so match the physical key, not `event.key`.
      const digit = /^Digit([1-9])$/.exec(event.code);
      if (digit && event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        open(tabs[Number(digit[1]) - 1]);
        return;
      }
      if (event.key === "Tab" && event.ctrlKey && !event.metaKey && !event.altKey) {
        open(stepThrough(tabs, activeKey, event.shiftKey ? -1 : 1));
        return;
      }
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        context: {
          terminalFocus: isTerminalFocused(),
          terminalOpen,
          modelPickerOpen: isModelPickerOpen(),
          isWeb: !isElectron,
          isDesktop: isElectron,
        },
      });
      const direction = threadTraversalDirectionFromCommand(command);
      if (direction !== null) open(stepThrough(tabs, activeKey, direction === "next" ? 1 : -1));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [keybindings, terminalOpen, tabs, activeKey, onOpen]);
}

/** True once `shouldShow` has stayed true for a moment, so a quick shortcut never flashes hints. */
function useHeldFor(shouldShow: boolean): boolean {
  const [showAt, setShowAt] = useState<number | null>(null);
  // The clock is read inside the updater: the compiler caches a bare clock read in render.
  if (shouldShow !== (showAt !== null)) {
    setShowAt(shouldShow ? () => deadlineAfter(THREAD_JUMP_HINT_SHOW_DELAY_MS) : null);
  }
  return useDeadlinePassed(showAt);
}
