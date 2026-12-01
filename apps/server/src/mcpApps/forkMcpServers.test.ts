import {
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
  type ForkMcpServer,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ForkMcpServers from "./forkMcpServers.ts";

const threadId = ThreadId.make("thread-mcp");
const providerSessionId = ProviderSessionId.make("provider-session-mcp");
const olderProviderThreadId = ProviderThreadId.make("provider-thread-old");
const activeProviderThreadId = ProviderThreadId.make("provider-thread-active");
const driver = ProviderDriverKind.make("claudeAgent");

const servers: ReadonlyArray<ForkMcpServer> = [
  { name: "nexus", status: "connected", toolCount: 3, source: "user" },
];

function makeLayer(input: {
  readonly providerSessionId?: ProviderSessionId | null;
  readonly runtime?: Partial<ProviderAdapter.ProviderAdapterV2SessionRuntime> | null;
}) {
  return ForkMcpServers.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: { activeProviderThreadId },
              providerThreads: [
                { id: olderProviderThreadId, providerSessionId: null },
                {
                  id: activeProviderThreadId,
                  providerSessionId:
                    input.providerSessionId === undefined
                      ? providerSessionId
                      : input.providerSessionId,
                },
              ] as Array<OrchestrationV2ProviderThread>,
            } as never),
        }),
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          get: () =>
            Effect.succeed(
              input.runtime == null
                ? Option.none()
                : Option.some(input.runtime as ProviderAdapter.ProviderAdapterV2SessionRuntime),
            ),
        }),
      ),
    ),
  );
}

const list = ForkMcpServers.ForkMcpServers.use((service) => service.list({ threadId }));
const update = (action: "reconnect" | "enable" | "disable") =>
  ForkMcpServers.ForkMcpServers.use((service) =>
    service.update({ threadId, server: "nexus", action }),
  );

describe("ForkMcpServers", () => {
  it.effect.each([
    { case: "no provider session ran", layer: makeLayer({ providerSessionId: null }) },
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

  it.effect("acts on the server, then returns the fresh list", () =>
    Effect.gen(function* () {
      const calls: Array<string> = [];
      const layer = makeLayer({
        runtime: {
          mcpServers: {
            list: () => Effect.sync(() => (calls.push("list"), servers)),
            reconnect: ({ server }) => Effect.sync(() => void calls.push(`reconnect ${server}`)),
            setEnabled: ({ server, enabled }) =>
              Effect.sync(() => void calls.push(`${enabled ? "enable" : "disable"} ${server}`)),
          },
        },
      });
      for (const action of ["reconnect", "enable", "disable"] as const) {
        const result = yield* update(action).pipe(Effect.provide(layer));
        assert.deepEqual(result.capabilities, { reconnect: true, toggle: true, signIn: false });
      }
      assert.deepEqual(calls, [
        "reconnect nexus",
        "list",
        "enable nexus",
        "list",
        "disable nexus",
        "list",
      ]);
    }),
  );

  it.effect.each([
    {
      case: "the agent lacks the action",
      runtime: { mcpServers: { list: () => Effect.succeed(servers) } },
      action: "disable",
      detail: "This agent can't turn an MCP server on or off from T3 Code.",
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
