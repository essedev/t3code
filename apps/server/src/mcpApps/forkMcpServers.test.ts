import { ProviderSessionId, ProviderThreadId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ForkMcpServer } from "@t3tools/contracts/forkMcpServers";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { assert, describe, it } from "@effect/vitest";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettingsService from "../serverSettings.ts";
import * as ForkMcpServers from "./forkMcpServers.ts";

const threadId = ThreadId.make("thread-mcp");
const providerSessionId = ProviderSessionId.make("provider-session-mcp");
const olderProviderThreadId = ProviderThreadId.make("provider-thread-old");
const activeProviderThreadId = ProviderThreadId.make("provider-thread-active");
const driver = ProviderDriverKind.make("claudeAgent");

const servers: ReadonlyArray<ForkMcpServer> = [
  { name: "nexus", status: "connected", toolCount: 3, source: "user" },
];

const olderProviderThread = {
  id: olderProviderThreadId,
  providerSessionId: null,
} as OrchestrationV2ProviderThread;
const activeProviderThread = {
  id: activeProviderThreadId,
  providerSessionId,
} as OrchestrationV2ProviderThread;

function makeLayer(input: {
  readonly runtime: Partial<ProviderAdapter.ProviderAdapterSessionRuntime> | null;
  readonly disabledAgentMcpServers?: ReadonlyArray<string>;
}) {
  return Layer.effect(
    ForkMcpServers.ForkMcpServers,
    ServerSettingsService.ServerSettingsService.use((settings) =>
      Effect.succeed(
        ForkMcpServers.makeService(
          () =>
            Effect.succeed(
              input.runtime === null
                ? null
                : {
                    providerThread: activeProviderThread,
                    runtime: input.runtime as ProviderAdapter.ProviderAdapterSessionRuntime,
                  },
            ),
          settings,
        ),
      ),
    ),
  ).pipe(
    Layer.provideMerge(
      ServerSettingsService.ServerSettingsService.layerTest({
        disabledAgentMcpServers: [...(input.disabledAgentMcpServers ?? [])],
        mcpServers: {
          linear: { enabled: true, transport: { type: "http", url: "https://mcp.test" } },
        },
      }),
    ),
  );
}

const savedOff = ServerSettingsService.ServerSettingsService.use((settings) =>
  settings.getSettings.pipe(Effect.map((current) => current.disabledAgentMcpServers)),
);

const list = ForkMcpServers.ForkMcpServers.use((service) => service.list({ threadId }));
const update = (action: "reconnect" | "enable" | "disable") =>
  ForkMcpServers.ForkMcpServers.use((service) =>
    service.update({ threadId, server: "nexus", action }),
  );

describe("ForkMcpServers", () => {
  it("reads the active provider thread, else the latest", () => {
    const providerThreads = [olderProviderThread, activeProviderThread];
    assert.equal(
      ForkMcpServers.currentProviderThread({
        thread: { activeProviderThreadId: olderProviderThreadId },
        providerThreads,
      }),
      olderProviderThread,
    );
    assert.equal(
      ForkMcpServers.currentProviderThread({
        thread: { activeProviderThreadId: null },
        providerThreads,
      }),
      activeProviderThread,
    );
  });

  it.effect.each([
    { case: "the session is not running", layer: makeLayer({ runtime: null }) },
    {
      case: "the session ended before the agent answered",
      layer: makeLayer({
        runtime: {
          mcpServers: {
            list: () =>
              Effect.fail(new ProviderAdapter.ProviderAdapterSessionStoppedError({ driver })),
          },
        },
      }),
    },
  ])("lists nothing and starts no session when $case", ({ layer }) =>
    Effect.gen(function* () {
      const result = yield* list;
      assert.equal(result.state, "no-session");
      assert.deepEqual(result.servers, []);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("reports an agent without the panel as unsupported", () =>
    Effect.gen(function* () {
      const result = yield* list;
      assert.equal(result.state, "unsupported");
      assert.equal(result.providerThreadId, activeProviderThreadId);
    }).pipe(Effect.provide(makeLayer({ runtime: {} }))),
  );

  it.effect("lists the active provider thread's servers with the actions its agent supports", () =>
    Effect.gen(function* () {
      const listed: Array<ProviderThreadId> = [];
      const result = yield* list.pipe(
        Effect.provide(
          makeLayer({
            runtime: {
              mcpServers: {
                list: ({ providerThread }) =>
                  Effect.sync(() => {
                    listed.push(providerThread.id);
                    return servers;
                  }),
              },
              mcpSignIn: {
                start: () => Effect.die("unused"),
                complete: () => Effect.die("unused"),
              },
            },
          }),
        ),
      );
      assert.deepEqual(result, {
        state: "live",
        providerThreadId: activeProviderThreadId,
        capabilities: { reconnect: false, toggle: false, signIn: true },
        servers,
      });
      assert.deepEqual(listed, [activeProviderThreadId]);
    }),
  );

  it.effect("marks T3's servers and lists the agent's servers T3 turned off", () =>
    Effect.gen(function* () {
      const result = yield* list.pipe(
        Effect.provide(
          makeLayer({
            disabledAgentMcpServers: ["nexus", "github", "linear"],
            runtime: {
              mcpServers: {
                list: () =>
                  Effect.succeed([
                    ...servers,
                    { name: "linear", status: "connected" },
                    { name: "t3-code", status: "connected", ownedByT3: true },
                  ]),
              },
            },
          }),
        ),
      );
      assert.deepEqual(result.servers, [
        { ...servers[0]!, offInT3: true },
        { name: "linear", status: "connected", fromT3Settings: true },
        { name: "t3-code", status: "connected", ownedByT3: true },
        { name: "github", status: "disabled", offInT3: true },
      ]);
    }),
  );

  it.effect("saves a server off for every thread and switches the live session where it can", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      let live: ForkMcpServer = servers[0]!;
      const layer = makeLayer({
        runtime: {
          mcpServers: {
            list: () => Effect.sync(() => [live]),
            reconnect: ({ server }) => Effect.sync(() => void calls.push(`reconnect ${server}`)),
            setEnabled: ({ server, enabled }) =>
              Effect.sync(() => {
                calls.push(`${enabled ? "enable" : "disable"} ${server}`);
                live = { name: server, status: enabled ? "connected" : "disabled" };
              }),
          },
        },
      });
      yield* Effect.gen(function* () {
        yield* update("reconnect");
        assert.deepEqual(yield* savedOff, []);
        const off = yield* update("disable");
        assert.deepEqual(yield* savedOff, ["nexus"]);
        assert.deepEqual(off.servers, [{ name: "nexus", status: "disabled", offInT3: true }]);
        yield* update("enable");
        assert.deepEqual(yield* savedOff, []);
      }).pipe(Effect.provide(layer));
      assert.deepEqual(calls, ["reconnect nexus", "disable nexus", "enable nexus"]);
    }),
  );

  it.effect("saves the choice for the next session when the agent can't switch it live", () =>
    Effect.gen(function* () {
      const result = yield* update("disable");
      assert.deepEqual(yield* savedOff, ["nexus"]);
      assert.deepEqual(result.servers, [{ ...servers[0]!, offInT3: true }]);
    }).pipe(
      Effect.provide(
        makeLayer({ runtime: { mcpServers: { list: () => Effect.succeed(servers) } } }),
      ),
    ),
  );

  it.effect.each([
    {
      case: "the agent lacks the action",
      runtime: { mcpServers: { list: () => Effect.succeed(servers) } },
      action: "reconnect",
      detail: "This agent can't reconnect an MCP server from T3 Code.",
    },
    {
      case: "the session is not running",
      runtime: null,
      action: "reconnect",
      detail: "The agent session has ended. Send a message, then try again.",
    },
    {
      case: "the agent fails with text that may hold a URL",
      runtime: {
        mcpServers: {
          list: () => Effect.succeed(servers),
          reconnect: () =>
            Effect.fail(
              new ProviderAdapter.ProviderAdapterProtocolError({
                driver,
                detail: "https://example.test/?token=secret refused",
              }),
            ),
        },
      },
      action: "reconnect",
      detail: "Couldn't reconnect nexus.",
    },
  ] as const)("fails with a fixed line when $case", ({ runtime, action, detail }) =>
    Effect.gen(function* () {
      const error = yield* update(action).pipe(Effect.flip);
      assert.equal(error._tag, "ForkMcpServersError");
      assert.equal(error.detail, detail);
    }).pipe(Effect.provide(makeLayer({ runtime }))),
  );
});
