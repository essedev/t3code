import { describe, expect, it } from "vite-plus/test";

import { systemBrowserAssetResource } from "./systemBrowser.logic";

describe("systemBrowserAssetResource", () => {
  it.each([
    // The server lets a page load its folder only when it is signed relative to the workspace.
    ["/srv/app", "/srv/app/out/report.html", { cwd: "/srv/app", path: "out/report.html" }],
    ["C:\\repo", "C:\\repo\\out\\report.html", { cwd: "C:\\repo", path: "out/report.html" }],
    ["/srv/app", "/tmp/report.html", { cwd: "/srv/app", path: "/tmp/report.html" }],
    [undefined, "/tmp/out/report.pdf", { cwd: "/tmp/out", path: "/tmp/out/report.pdf" }],
  ])("signs %s + %s", (workspaceRoot, absolutePath, expected) => {
    expect(systemBrowserAssetResource(absolutePath, workspaceRoot)).toEqual({
      _tag: "draft-workspace-file",
      ...expected,
    });
  });
});
