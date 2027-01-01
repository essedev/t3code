/**
 * The fork's MCP panel (`/mcp`): lists a thread's agent MCP servers and acts on one, through the
 * session that runs the thread. Like `McpSignIn.ts`, it never starts a session. Turning a server on
 * or off saves upstream's `disabledAgentMcpServers`, so the choice outlives the session.
 */
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ForkMcpServer,
  ForkMcpServersError,
  type ForkMcpServersListInput,
  type ForkMcpServersResult,
  type ForkMcpServersUpdateInput,
} from "@t3tools/contracts/forkMcpServers";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { isT3McpServer } from "@t3tools/shared/agentTools";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ServerSettingsService from "../serverSettings.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";

export class ForkMcpServers extends Context.Service<
  ForkMcpServers,
  {
    readonly list: (
      input: ForkMcpServersListInput,
    ) => Effect.Effect<ForkMcpServersResult, ForkMcpServersError>;
    /** Acts on one server, then returns the fresh list. */
    readonly update: (
      input: ForkMcpServersUpdateInput,
    ) => Effect.Effect<ForkMcpServersResult, ForkMcpServersError>;
  }
>()("t3/mcpApps/forkMcpServers") {}

const isForkMcpServersError = Schema.is(ForkMcpServersError);

const NO_CAPABILITIES = { reconnect: false, toggle: false, signIn: false } as const;

const NO_SESSION: ForkMcpServersResult = {
  state: "no-session",
  providerThreadId: null,
  capabilities: NO_CAPABILITIES,
  servers: [],
};

const SESSION_ENDED = "The agent session has ended. Send a message, then try again.";
// The CLI answers from memory; a session that stops answering must not leave a spinner forever.
const LIST_TIMEOUT = "10 seconds";

/** A thread's current provider thread and the live runtime of its session. */
export interface ResolvedSession {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
}

type ResolveError =
  | Effect.Error<
      ReturnType<ThreadManagementService.ThreadManagementService["Service"]["getThreadRecords"]>
    >
  | Effect.Error<ReturnType<ProviderSessionManager.ProviderSessionManagerV2["Service"]["get"]>>;

/** The settings the panel reads and writes. */
export type PanelSettings = Pick<
  ServerSettingsService.ServerSettingsService["Service"],
  "getSettings" | "updateSettings"
>;

/**
 * The live list marked against T3 Code's settings, plus the agent's own servers T3 Code turned
 * off that the session does not report: Claude drops a denied server from its status entirely.
 */
function markServers(
  live: ReadonlyArray<ForkMcpServer>,
  settings: Pick<
    ServerSettings,
    "disabledAgentMcpServers" | "mcpServers" | "projectSettingsOverrides"
  >,
): ReadonlyArray<ForkMcpServer> {
  const off = new Set(
    settings.disabledAgentMcpServers.filter((name) => !isT3McpServer(settings, name)),
  );
  const marked = live.map((server): ForkMcpServer => {
    if (server.ownedByT3 === true) return server;
    if (isT3McpServer(settings, server.name)) return { ...server, fromT3Settings: true };
    return off.has(server.name) ? { ...server, offInT3: true } : server;
  });
  const listed = new Set(live.map((server) => server.name));
  const missing = [...off]
    .filter((name) => !listed.has(name))
    .toSorted((left, right) => left.localeCompare(right))
    .map((name): ForkMcpServer => ({ name, status: "disabled", offInT3: true }));
  return [...marked, ...missing];
}

/** The service over a lookup of the thread's running session (`null` when none runs) and settings. */
export const makeService = (
  resolve: (threadId: ThreadId) => Effect.Effect<ResolvedSession | null, ResolveError>,
  settings: PanelSettings,
) => {
  // Settings arrays are replaced whole: two quick switches must not drop each other's change.
  const settingsWrite = Semaphore.makeUnsafe(1);

  const listLive = (resolved: ResolvedSession, threadId: ThreadId) =>
    resolved.runtime.mcpServers === undefined
      ? Effect.succeed([])
      : resolved.runtime.mcpServers.list({ providerThread: resolved.providerThread }).pipe(
          Effect.timeoutOrElse({
            duration: LIST_TIMEOUT,
            orElse: () =>
              Effect.fail(
                new ForkMcpServersError({
                  threadId,
                  detail: "The agent didn't list its MCP servers in time. Try Refresh.",
                }),
              ),
          }),
        );

  const listResolved = Effect.fn("ForkMcpServers.listResolved")(function* (
    resolved: ResolvedSession | null,
    threadId: ThreadId,
  ) {
    if (resolved === null) return NO_SESSION;
    const { providerThread, runtime } = resolved;
    const mcpServers = runtime.mcpServers;
    if (mcpServers === undefined) {
      return {
        state: "unsupported",
        providerThreadId: providerThread.id,
        capabilities: NO_CAPABILITIES,
        servers: [],
      } satisfies ForkMcpServersResult;
    }
    const live = yield* listLive(resolved, threadId);
    return {
      state: "live",
      providerThreadId: providerThread.id,
      capabilities: {
        reconnect: mcpServers.reconnect !== undefined,
        toggle: mcpServers.setEnabled !== undefined,
        signIn: runtime.mcpSignIn !== undefined,
      },
      servers: markServers(live, yield* settings.getSettings),
    } satisfies ForkMcpServersResult;
  });

  /** Adapter and lookup failures can echo URLs or tokens, so callers see only a fixed line. */
  const toError = (threadId: ThreadId, detail: string) => (cause: unknown) =>
    isForkMcpServersError(cause)
      ? Effect.fail(cause)
      : Effect.logWarning("fork-mcp-servers.failed", {
          threadId,
          cause: Predicate.hasProperty(cause, "_tag") ? cause._tag : "unknown",
        }).pipe(Effect.andThen(Effect.fail(new ForkMcpServersError({ threadId, detail }))));

  const list = Effect.fn("ForkMcpServers.list")(
    function* (input: ForkMcpServersListInput) {
      return yield* listResolved(yield* resolve(input.threadId), input.threadId);
    },
    (effect, input) =>
      effect.pipe(
        // The session can end between the lookup and the agent's answer.
        Effect.catchTags({ ProviderAdapterSessionStoppedError: () => Effect.succeed(NO_SESSION) }),
        Effect.catch(toError(input.threadId, "Couldn't read the agent's MCP servers.")),
      ),
  );

  const saveOff = (server: string, off: boolean) =>
    settingsWrite.withPermits(1)(
      Effect.gen(function* () {
        const current = (yield* settings.getSettings).disabledAgentMcpServers;
        if (current.includes(server) === off) return;
        const others = current.filter((name) => name !== server);
        yield* settings.updateSettings({
          disabledAgentMcpServers: off ? [...others, server] : others,
        });
      }),
    );

  const reconnect = Effect.fn("ForkMcpServers.reconnect")(function* (
    resolved: ResolvedSession,
    input: ForkMcpServersUpdateInput,
  ) {
    const { threadId, server } = input;
    const act = resolved.runtime.mcpServers?.reconnect?.({
      providerThread: resolved.providerThread,
      server,
    });
    if (act === undefined) {
      return yield* new ForkMcpServersError({
        threadId,
        detail: "This agent can't reconnect an MCP server from T3 Code.",
      });
    }
    yield* act.pipe(
      Effect.catchTags({
        ProviderAdapterSessionStoppedError: () =>
          Effect.fail(new ForkMcpServersError({ threadId, detail: SESSION_ENDED })),
      }),
      Effect.catch(toError(threadId, `Couldn't reconnect ${server}.`)),
    );
  });

  /**
   * Saves the choice for every thread, then applies it to the running session where the agent can;
   * a session that can't change keeps the server until it is replaced.
   */
  const setEnabled = Effect.fn("ForkMcpServers.setEnabled")(function* (
    resolved: ResolvedSession,
    input: ForkMcpServersUpdateInput,
  ) {
    const { threadId, server } = input;
    const enabled = input.action === "enable";
    const fail = (detail: string) => new ForkMcpServersError({ threadId, detail });
    const current = yield* settings.getSettings;
    const listed = (yield* listLive(resolved, threadId)).find((entry) => entry.name === server);
    if (listed?.ownedByT3 === true) {
      return yield* fail("T3 Code's own MCP server can't be changed from the panel.");
    }
    if (isT3McpServer(current, server)) {
      return yield* fail(`${server} comes from T3 Code's settings. Turn it on or off in Settings.`);
    }
    yield* saveOff(server, !enabled).pipe(
      Effect.catch(
        toError(threadId, enabled ? `Couldn't turn ${server} on.` : `Couldn't turn ${server} off.`),
      ),
    );
    const live = resolved.runtime.mcpServers?.setEnabled;
    // A server the session never loaded can't be switched in it; the next session loads it.
    if (live === undefined || listed === undefined) return;
    if ((listed.status === "disabled") === !enabled) return;
    yield* live({ providerThread: resolved.providerThread, server, enabled }).pipe(
      Effect.catchTags({ ProviderAdapterSessionStoppedError: () => Effect.void }),
      Effect.catch(
        toError(
          threadId,
          `Saved, but the running session couldn't change ${server}. Its next session will.`,
        ),
      ),
    );
  });

  const update = Effect.fn("ForkMcpServers.update")(
    function* (input: ForkMcpServersUpdateInput) {
      const { threadId } = input;
      const resolved = yield* resolve(threadId);
      if (resolved === null) {
        return yield* new ForkMcpServersError({ threadId, detail: SESSION_ENDED });
      }
      yield* input.action === "reconnect"
        ? reconnect(resolved, input)
        : setEnabled(resolved, input);
      return yield* listResolved(resolved, threadId).pipe(
        Effect.catch(toError(threadId, "Done, but the list couldn't be reloaded. Use Refresh.")),
      );
    },
    (effect, input) =>
      effect.pipe(
        Effect.catchTags({
          ProviderAdapterSessionStoppedError: () =>
            Effect.fail(
              new ForkMcpServersError({ threadId: input.threadId, detail: SESSION_ENDED }),
            ),
        }),
        Effect.catch(toError(input.threadId, "Couldn't update the agent's MCP servers.")),
      ),
  );

  return ForkMcpServers.of({ list, update });
};

/** The provider thread that runs the thread now: its active one, else the latest. */
export const currentProviderThread = (records: {
  readonly thread: { readonly activeProviderThreadId: OrchestrationV2ProviderThread["id"] | null };
  readonly providerThreads: ReadonlyArray<OrchestrationV2ProviderThread>;
}) =>
  records.providerThreads.find(
    (candidate) => candidate.id === records.thread.activeProviderThreadId,
  ) ?? records.providerThreads.at(-1);

const make = Effect.gen(function* () {
  const settings = yield* ServerSettingsService.ServerSettingsService;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;

  const resolve = Effect.fn("ForkMcpServers.resolve")(function* (threadId: ThreadId) {
    const projection = yield* threadManagement.getThreadRecords(threadId, ["providerThreads"]);
    const providerThread = currentProviderThread(projection);
    if (providerThread?.providerSessionId == null) return null;
    const runtime = Option.getOrUndefined(
      yield* providerSessions.get(providerThread.providerSessionId),
    );
    if (runtime === undefined) return null;
    return { providerThread, runtime } satisfies ResolvedSession;
  });

  return makeService(resolve, settings);
});

export const layer = Layer.effect(ForkMcpServers, make);
