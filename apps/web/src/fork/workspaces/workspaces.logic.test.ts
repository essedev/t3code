import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  assignWorkspaceToGroup,
  buildWorkspaceSidebarModel,
  bumpWorkspace,
  needsYouSnapshot,
  newlyNeedingYou,
  moveWorkspace,
  moveWorkspaceGroup,
  removeWorkspaceGroup,
  renameWorkspaceGroup,
  reorderTabs,
  searchTabs,
  settledScopes,
  tabAfterClosing,
  tabMoveDestination,
  workspaceAfterClosing,
} from "./workspaces.logic";

const NOW = "2026-11-02T16:20:00.000Z";
const environmentId = EnvironmentId.make("local");

function project(key: string, overrides: Partial<SidebarProjectSnapshot> = {}) {
  // Only the fields the model reads; the rest of the snapshot is display data.
  return {
    projectKey: key,
    displayName: key,
    pinned: false,
    archived: false,
    memberProjectRefs: [{ environmentId, projectId: ProjectId.make(key) }],
    ...overrides,
  } as unknown as SidebarProjectSnapshot;
}

function thread(id: string, projectKey: string, overrides: Partial<EnvironmentThreadShell> = {}) {
  // Only the fields section and status resolution read.
  return {
    environmentId,
    id: ThreadId.make(id),
    projectId: ProjectId.make(projectKey),
    title: id,
    createdAt: "2026-11-01T10:00:00.000Z",
    updatedAt: "2026-11-01T10:00:00.000Z",
    pinnedAt: null,
    pinOrderKey: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    interactionMode: "default",
    latestRun: null,
    runtime: null,
    lastVisitedAt: null,
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

const group = (id: string, projectKeys: string[]) => ({ id, name: id, projectKeys });

function listedKeys(model: ReturnType<typeof buildWorkspaceSidebarModel>): string[] {
  return [
    ...model.pinned,
    ...model.groups.flatMap((view) => view.workspaces),
    ...model.ungrouped,
  ].map((workspace) => workspace.key);
}

describe("buildWorkspaceSidebarModel", () => {
  it("splits tabs by section and orders pinned, then live by creation", () => {
    const model = buildWorkspaceSidebarModel({
      projects: [project("t3code")],
      threads: [
        thread("late", "t3code", { createdAt: "2026-11-02T09:00:00.000Z" }),
        thread("early", "t3code", { createdAt: "2026-11-01T09:00:00.000Z" }),
        thread("pinned", "t3code", { pinnedAt: "2026-11-01T00:00:00.000Z" }),
        thread("settled", "t3code", { settledOverride: "settled" }),
        thread("snoozed", "t3code", {
          snoozedUntil: "2026-11-03T08:00:00.000Z",
          snoozedAt: "2026-11-02T08:00:00.000Z",
        }),
        thread("woke", "t3code", {
          snoozedUntil: "2026-11-02T08:00:00.000Z",
          snoozedAt: "2026-11-01T08:00:00.000Z",
        }),
      ],
      lastVisitedAtByKey: {},
      groups: [],
      now: NOW,
    });
    const workspace = model.workspaceByKey.get("t3code")!;
    expect(workspace.openTabs.map((tab) => tab.thread.id)).toEqual([
      "pinned",
      "early",
      "woke",
      "late",
    ]);
    expect(workspace.snoozedTabs.map((tab) => tab.thread.id)).toEqual(["snoozed"]);
    expect(workspace.settledTabs.map((tab) => tab.thread.id)).toEqual(["settled"]);
    expect(workspace.openTabs.find((tab) => tab.thread.id === "woke")?.status?.kind).toBe("woke");

    const dragged = buildWorkspaceSidebarModel({
      projects: [project("t3code")],
      threads: [
        thread("late", "t3code", { createdAt: "2026-11-02T09:00:00.000Z" }),
        thread("early", "t3code", { createdAt: "2026-11-01T09:00:00.000Z" }),
        thread("new", "t3code", { createdAt: "2026-11-02T10:00:00.000Z" }),
      ],
      lastVisitedAtByKey: {},
      groups: [],
      // A tab the saved order does not name yet goes to the end, like a new browser tab.
      tabOrder: { t3code: ["local:late", "local:early", "local:gone"] },
      now: NOW,
    }).workspaceByKey.get("t3code")!;
    expect(dragged.openTabs.map((tab) => tab.thread.id)).toEqual(["late", "early", "new"]);
    expect(tabAfterClosing(dragged.openTabs, "local:early")?.thread.id).toBe("new");
    expect(tabAfterClosing(dragged.openTabs, "local:new")?.thread.id).toBe("early");
    expect(reorderTabs(dragged.openTabs, "local:new", "local:late")).toEqual([
      "local:new",
      "local:late",
      "local:early",
    ]);
  });

  it("badges the workspace with the most urgent open tab and lists it under Needs you", () => {
    const model = buildWorkspaceSidebarModel({
      projects: [project("relay")],
      threads: [
        thread("working", "relay", {
          runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        }),
        thread("asking", "relay", { hasPendingUserInput: true }),
        thread("parked", "relay", { hasPendingApprovals: true, settledOverride: "settled" }),
      ],
      lastVisitedAtByKey: {},
      groups: [],
      now: NOW,
    });
    const workspace = model.workspaceByKey.get("relay")!;
    expect(workspace.status).toEqual({ kind: "input", label: "Input", needsYou: true });
    expect(workspace.leadTab?.thread.id).toBe("asking");
    expect(model.needsYou.map((tab) => tab.thread.id)).toEqual(["asking"]);

    const failedRun = {
      status: "failed",
      completedAt: "2026-11-02T10:00:00.000Z",
    } as EnvironmentThreadShell["latestRun"];
    const failing = (lastVisitedAt: string | null) =>
      buildWorkspaceSidebarModel({
        projects: [project("relay")],
        threads: [thread("failing", "relay", { latestRun: failedRun, lastVisitedAt })],
        lastVisitedAtByKey: {},
        groups: [],
        now: NOW,
      });
    const unseen = failing("2026-11-02T09:00:00.000Z");
    expect(unseen.workspaceByKey.get("relay")!.status).toEqual({
      kind: "failed",
      label: "Failed",
      needsYou: true,
    });
    // Visiting the thread keeps the failure on the tab but takes it out of Needs you.
    const seen = failing("2026-11-02T11:00:00.000Z");
    expect(seen.workspaceByKey.get("relay")!.status).toEqual({
      kind: "failed",
      label: "Failed",
      needsYou: false,
    });
    expect(seen.needsYou).toEqual([]);
  });

  it("lists pinned, then groups, then the rest, and only workspaces with open tabs", () => {
    const model = buildWorkspaceSidebarModel({
      projects: [
        project("a"),
        project("b"),
        project("c", { pinned: true }),
        project("d"),
        project("quiet"),
        project("idle"),
        project("current"),
        project("gone", { archived: true }),
      ],
      threads: [
        thread("a1", "a"),
        thread("b1", "b"),
        thread("d1", "d"),
        thread("idle1", "idle", { settledOverride: "settled" }),
      ],
      lastVisitedAtByKey: {},
      // "c" is pinned and "missing" no longer exists, so neither shows in a group. "rest" has
      // only a quiet member and hides; "new" has no members and shows so a row can be dropped in.
      groups: [
        group("work", ["d", "c", "missing"]),
        group("side", ["a", "d", "quiet"]),
        group("rest", ["idle"]),
        group("new", []),
      ],
      workspaceOrder: ["current", "b"],
      activeWorkspaceKey: "current",
      now: NOW,
    });
    expect(model.pinned.map((workspace) => workspace.key)).toEqual(["c"]);
    expect(
      model.groups.map((view) => [view.group.id, view.workspaces.map((ws) => ws.key)]),
    ).toEqual([
      ["work", ["d"]],
      ["side", ["a"]],
      ["new", []],
    ]);
    expect(model.ungrouped.map((workspace) => workspace.key)).toEqual(["current", "b"]);
    // Closing the last tab moves on to the next listed workspace, else the previous one.
    expect(workspaceAfterClosing(model, "a")?.key).toBe("current");
    expect(workspaceAfterClosing(model, "b")?.key).toBe("current");
    expect(
      model.workspaces.filter((ws) => !listedKeys(model).includes(ws.key)).map((ws) => ws.key),
    ).toEqual(["quiet", "idle"]);
  });
});

describe("workspace group edits", () => {
  const groups = [group("one", ["a", "b"]), group("two", ["c"])];

  it("moves a workspace between groups and out of every group", () => {
    expect(assignWorkspaceToGroup(groups, "a", "two")).toEqual([
      group("one", ["b"]),
      group("two", ["c", "a"]),
    ]);
    expect(assignWorkspaceToGroup(groups, "c", null)).toEqual([
      group("one", ["a", "b"]),
      group("two", []),
    ]);
  });

  it("reorders groups, clamped at the ends", () => {
    expect(moveWorkspaceGroup(groups, "two", -1).map((g) => g.id)).toEqual(["two", "one"]);
    expect(moveWorkspaceGroup(groups, "two", 1).map((g) => g.id)).toEqual(["one", "two"]);
  });

  it("drags a workspace within a group, across groups, out of them and into pinned", () => {
    const base = { groups, workspaceOrder: ["x", "y"] };
    const within = moveWorkspace({
      ...base,
      key: "b",
      from: "group:one",
      to: "group:one",
      targetKeys: ["a", "b"],
      overKey: "a",
    });
    expect(within.groups[0]!.projectKeys).toEqual(["b", "a"]);
    expect(within.pinned).toBeNull();

    const across = moveWorkspace({
      ...base,
      key: "a",
      from: "group:one",
      to: "group:two",
      targetKeys: ["c"],
      overKey: "c",
    });
    expect(across.groups).toEqual([group("one", ["b"]), group("two", ["a", "c"])]);

    const out = moveWorkspace({
      ...base,
      key: "a",
      from: "group:one",
      to: "ungrouped",
      targetKeys: ["x", "y"],
      overKey: "y",
    });
    expect(out.groups[0]!.projectKeys).toEqual(["b"]);
    expect(out.workspaceOrder).toEqual(["x", "a", "y"]);

    const pinned = moveWorkspace({
      ...base,
      key: "y",
      from: "ungrouped",
      to: "pinned",
      targetKeys: [],
      overKey: null,
    });
    expect(pinned.pinned).toBe(true);
    expect(pinned.workspaceOrder).toEqual(["y", "x"]);
  });

  it("keeps the old name for a blank rename and ungroups on removal", () => {
    expect(renameWorkspaceGroup(groups, "one", "  ")[0]!.name).toBe("one");
    expect(renameWorkspaceGroup(groups, "one", " Work ")[0]!.name).toBe("Work");
    expect(removeWorkspaceGroup(groups, "one")).toEqual([group("two", ["c"])]);
  });
});

describe("workspace bump on unseen activity", () => {
  it("bumps workspaces whose tab starts waiting on the user, unless it is the tab on screen", () => {
    const build = (asking: boolean, failing: boolean) =>
      buildWorkspaceSidebarModel({
        projects: [project("a"), project("b"), project("c")],
        threads: [
          thread("a1", "a", { hasPendingUserInput: asking }),
          thread("b1", "b", { hasPendingApprovals: failing }),
          thread("c1", "c", { hasPendingApprovals: true }),
        ],
        lastVisitedAtByKey: {},
        groups: [],
        now: NOW,
      });
    const before = needsYouSnapshot(build(false, false));
    const after = needsYouSnapshot(build(true, true));
    expect(newlyNeedingYou(before, after, null)).toEqual(["a", "b"]);
    expect(newlyNeedingYou(before, after, "local:b1")).toEqual(["a"]);
    // A tab that already waited (c1) moves nothing.
    expect(newlyNeedingYou(after, after, null)).toEqual([]);
    // Threads arriving while the app loads move nothing either.
    const empty = needsYouSnapshot(
      buildWorkspaceSidebarModel({ projects: [], threads: [], lastVisitedAtByKey: {}, groups: [] }),
    );
    expect(newlyNeedingYou(empty, after, null)).toEqual([]);
  });

  it("moves to the top of its group or of the ungrouped list, and leaves pinned ones", () => {
    const groups = [group("one", ["a", "b"])];
    expect(bumpWorkspace({ groups, workspaceOrder: ["x"], key: "b", pinned: false })).toEqual({
      groups: [group("one", ["b", "a"])],
      workspaceOrder: ["x"],
    });
    expect(bumpWorkspace({ groups, workspaceOrder: ["x", "y"], key: "y", pinned: false })).toEqual({
      groups,
      workspaceOrder: ["y", "x"],
    });
    expect(bumpWorkspace({ groups, workspaceOrder: ["y"], key: "y", pinned: false })).toBeNull();
    expect(bumpWorkspace({ groups, workspaceOrder: [], key: "z", pinned: true })).toBeNull();
  });
});

describe("settledScopes", () => {
  // The scopes key the Settled search: a key that follows the sidebar's activity order changes
  // when the search mounts older threads, which reorders the sidebar, in a render loop.
  it("does not depend on the sidebar's project order", () => {
    const modelOf = (keys: string[]) =>
      buildWorkspaceSidebarModel({
        projects: keys.map((key) => project(key)),
        threads: [],
        lastVisitedAtByKey: {},
        groups: [],
        now: NOW,
      });
    expect(settledScopes(modelOf(["b", "a", "c"]))).toEqual(
      settledScopes(modelOf(["c", "b", "a"])),
    );
  });
});

describe("searchTabs", () => {
  it("matches titles and workspace names ignoring case and accents, then server matches", () => {
    const tabs = buildWorkspaceSidebarModel({
      projects: [project("relay"), project("città")],
      threads: [
        thread("Sidebar polish", "relay"),
        thread("Release notes", "relay"),
        thread("Mappa", "città"),
      ],
      lastVisitedAtByKey: {},
      groups: [],
      now: NOW,
    }).workspaces.flatMap((workspace) => workspace.openTabs);
    const nameOf = (tab: (typeof tabs)[number]) => String(tab.thread.projectId);
    const ids = (found: typeof tabs) => found.map((tab) => tab.thread.id);
    expect(ids(searchTabs(tabs, "  ", nameOf))).toEqual([
      "Sidebar polish",
      "Release notes",
      "Mappa",
    ]);
    expect(ids(searchTabs(tabs, "SIDE", nameOf))).toEqual(["Sidebar polish"]);
    expect(ids(searchTabs(tabs, "citta", nameOf))).toEqual(["Mappa"]);
    expect(ids(searchTabs(tabs, "budget", nameOf, new Set(["local:Release notes"])))).toEqual([
      "Release notes",
    ]);
  });
});

describe("tabMoveDestination", () => {
  const member = (id: string, overrides: Record<string, unknown> = {}) => ({
    environmentId,
    id: ProjectId.make(id),
    archivedAt: null,
    isScratch: false,
    ...overrides,
  });
  const workspace = (...members: ReturnType<typeof member>[]) =>
    project("web", { memberProjects: members } as unknown as Partial<SidebarProjectSnapshot>);

  it("moves to the workspace's live member in the thread's environment", () => {
    const target = workspace(
      member("web-old", { archivedAt: NOW }),
      member("web-scratch", { isScratch: true }),
      member("web-remote", { environmentId: EnvironmentId.make("remote") }),
      member("web"),
    );
    expect(tabMoveDestination(target, thread("t1", "api"))).toBe("web");
  });

  it("moves nothing onto the thread's own workspace or one with no member to take it", () => {
    expect(tabMoveDestination(workspace(member("web"), member("api")), thread("t1", "api"))).toBe(
      null,
    );
    expect(
      tabMoveDestination(workspace(member("web", { isScratch: true })), thread("t1", "api")),
    ).toBe(null);
  });
});
