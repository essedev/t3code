import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { assert, describe, it } from "@effect/vitest";
import type * as CodexSchema from "effect-codex-app-server/schema";
import * as Effect from "effect/Effect";

import {
  claudeMcpServer,
  codexMcpServer,
  makeClaudeMcpServers,
  makeCodexMcpServers,
} from "./forkMcpServers.ts";

const codexEntry = (
  overrides: Partial<CodexSchema.V2ListMcpServerStatusResponse["data"][number]>,
): CodexSchema.V2ListMcpServerStatusResponse["data"][number] => ({
  name: "nexus",
  authStatus: "unsupported",
  resources: [],
  resourceTemplates: [],
  tools: {},
  ...overrides,
});

const tool = (name: string) => ({ name, inputSchema: {} });

describe("claudeMcpServer", () => {
  it("counts tools only on a connected server and falls back to the scope for the source", () => {
    assert.deepEqual(
      claudeMcpServer({
        name: "nexus",
        status: "connected",
        scope: "user",
        tools: [{ name: "a" }, { name: "b" }],
      }),
      { name: "nexus", status: "connected", toolCount: 2, source: "user" },
    );
    assert.deepEqual(
      claudeMcpServer({
        name: "linear",
        status: "needs-auth",
        scope: "claudeai",
        source: "claudeai",
        tools: [],
      }),
      { name: "linear", status: "needs-auth", source: "claudeai" },
    );
  });

  it("keeps one bounded line of a long failure", () => {
    const server = claudeMcpServer({
      name: "x",
      status: "failed",
      error: `  ${"e".repeat(900)}\n`,
    });
    assert.equal(server.error?.length, 500);
    assert.isTrue(server.error?.endsWith("…"));
  });

  // Anyone who can read the thread sees the list, so a failure never carries a credential.
  it("keeps a failing URL's origin and path and drops its query and credentials", () => {
    const server = claudeMcpServer({
      name: "x",
      status: "failed",
      error:
        "GET https://user:pw@mcp.example.com/sse?api_key=sk-123 failed: 401, Authorization: Bearer abc.def token=ghp_456",
    });
    assert.equal(
      server.error,
      "GET https://mcp.example.com/sse failed: 401, Authorization <redacted> token <redacted>",
    );
    // Prose that names a credential keeps its words.
    assert.equal(
      claudeMcpServer({
        name: "x",
        status: "failed",
        error: "OAuth authorization required; token expired",
      }).error,
      "OAuth authorization required; token expired",
    );
    assert.equal(
      claudeMcpServer({ name: "x", status: "failed", error: "sent Bearer abc.def" }).error,
      "sent Bearer <redacted>",
    );
  });

  it("lists T3 Code's own server without actions and refuses to change it", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const servers = makeClaudeMcpServers({
        driver: ProviderDriverKind.make("claudeAgent"),
        ownServers: new Set(["t3-code"]),
        liveQuery: () =>
          Effect.succeed({
            query: {
              mcpServerStatus: Effect.succeed([{ name: "t3-code", status: "connected" as const }]),
              reconnectMcpServer: (server) => Effect.sync(() => void calls.push(server)),
              toggleMcpServer: (server) => Effect.sync(() => void calls.push(server)),
            },
          }),
      });
      const providerThread = {} as OrchestrationV2ProviderThread;
      assert.deepEqual(yield* servers.list({ providerThread }), [
        { ownedByT3: true, name: "t3-code", status: "connected" },
      ]);
      const refused = yield* Effect.flip(
        servers.setEnabled!({ providerThread, server: "t3-code", enabled: false }),
      );
      assert.equal(refused._tag, "ProviderAdapterProtocolError");
      assert.include(
        refused._tag === "ProviderAdapterProtocolError" ? refused.detail : "",
        "T3 Code's own MCP server",
      );
      assert.deepEqual(calls, []);
    }).pipe(Effect.runPromise));
});

describe("codexMcpServer", () => {
  it.each([
    { runtimeStatus: "connected", status: "connected" },
    { runtimeStatus: "starting", status: "pending" },
    { runtimeStatus: "notStarted", status: "pending" },
    { runtimeStatus: "authenticationRequired", status: "needs-auth" },
    { runtimeStatus: "cancelled", status: "failed" },
    { runtimeStatus: "disabled", status: "disabled" },
  ] as const)("maps $runtimeStatus to $status", ({ runtimeStatus, status }) => {
    assert.equal(codexMcpServer(codexEntry({ runtimeStatus })).status, status);
  });

  it.each([
    { case: "a sign-in is missing", entry: { authStatus: "notLoggedIn" }, status: "needs-auth" },
    { case: "tools failed to list", entry: { toolsError: "boom" }, status: "failed" },
    { case: "tools are listed", entry: { tools: { a: tool("a") } }, status: "connected" },
    { case: "nothing is known yet", entry: {}, status: "pending" },
  ] as const)("without a runtime status, reads the server as $status when $case", (testCase) => {
    assert.equal(
      codexMcpServer(codexEntry({ ...testCase.entry, runtimeStatus: null })).status,
      testCase.status,
    );
  });

  it("reports the tool count, the failure and a plugin source", () => {
    assert.deepEqual(
      codexMcpServer(
        codexEntry({ runtimeStatus: "connected", pluginId: "github", tools: { a: tool("a") } }),
      ),
      { name: "nexus", status: "connected", toolCount: 1, source: "plugin" },
    );
    assert.deepEqual(codexMcpServer(codexEntry({ runtimeStatus: "failed", toolsError: "boom" })), {
      name: "nexus",
      status: "failed",
      error: "boom",
    });
  });
});

describe("makeCodexMcpServers", () => {
  it.effect("follows the cursor until Codex says there are no more pages", () =>
    Effect.gen(function* () {
      const cursors: Array<string | null> = [];
      const pages: Record<string, CodexSchema.V2ListMcpServerStatusResponse> = {
        start: { data: [codexEntry({ name: "a" })], nextCursor: "page-2" },
        "page-2": { data: [codexEntry({ name: "b" })], nextCursor: null },
      };
      const mcpServers = makeCodexMcpServers({
        driver: ProviderDriverKind.make("codex"),
        ownServers: new Set(),
        listPage: (_, cursor) =>
          Effect.sync(() => {
            cursors.push(cursor);
            return pages[cursor ?? "start"]!;
          }),
      });
      const servers = yield* mcpServers.list({
        providerThread: {} as OrchestrationV2ProviderThread,
      });
      assert.deepEqual(
        servers.map((server) => server.name),
        ["a", "b"],
      );
      assert.deepEqual(cursors, [null, "page-2"]);
      assert.isUndefined(mcpServers.reconnect);
      assert.isUndefined(mcpServers.setEnabled);
    }),
  );
});
