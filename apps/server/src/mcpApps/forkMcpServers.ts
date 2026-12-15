/**
 * The fork's MCP panel (`/mcp`): lists a thread's agent MCP servers and acts on one, through the
 * session that runs the thread. Like `McpSignIn.ts`, it never starts a session.
 */
import {
  ForkMcpServersError,
  type ForkMcpServersListInput,
  type ForkMcpServersResult,
  type ForkMcpServersUpdateInput,
  type OrchestrationV2ProviderThread,
  type ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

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
  readonly runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime;
}

type ResolveError =
  | Effect.Error<
      ReturnType<ThreadManagementService.ThreadManagementService["Service"]["getThreadRecords"]>
    >
  | Effect.Error<ReturnType<ProviderSessionManager.ProviderSessionManagerV2["Service"]["get"]>>;

/** The service over a lookup of the thread's running session; `null` when none runs. */
export const makeService = (
  resolve: (threadId: ThreadId) => Effect.Effect<ResolvedSession | null, ResolveError>,
) => {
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
    const servers = yield* mcpServers.list({ providerThread }).pipe(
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
    return {
      state: "live",
      providerThreadId: providerThread.id,
      capabilities: {
        reconnect: mcpServers.reconnect !== undefined,
        toggle: mcpServers.setEnabled !== undefined,
        signIn: runtime.mcpSignIn !== undefined,
      },
      servers,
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

  const update = Effect.fn("ForkMcpServers.update")(
    function* (input: ForkMcpServersUpdateInput) {
      const { threadId, server, action } = input;
      const fail = (detail: string) => new ForkMcpServersError({ threadId, detail });
      const resolved = yield* resolve(threadId);
      if (resolved === null) return yield* fail(SESSION_ENDED);
      const { providerThread, runtime } = resolved;
      const mcpServers = runtime.mcpServers;
      const enabled = action === "enable";
      const act =
        action === "reconnect"
          ? mcpServers?.reconnect?.({ providerThread, server })
          : mcpServers?.setEnabled?.({ providerThread, server, enabled });
      if (act === undefined) {
        return yield* fail(
          action === "reconnect"
            ? "This agent can't reconnect an MCP server from T3 Code."
            : "This agent can't turn an MCP server on or off from T3 Code.",
        );
      }
      const failure =
        action === "reconnect"
          ? `Couldn't reconnect ${server}.`
          : enabled
            ? `Couldn't turn ${server} on.`
            : `Couldn't turn ${server} off.`;
      yield* act.pipe(
        Effect.catchTags({
          ProviderAdapterSessionStoppedError: () => Effect.fail(fail(SESSION_ENDED)),
        }),
        Effect.catch(toError(threadId, failure)),
      );
      return yield* listResolved(resolved, threadId).pipe(
        Effect.mapError(() => fail(`Done, but the list couldn't be reloaded. Use Refresh.`)),
      );
    },
    (effect, input) =>
      effect.pipe(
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

  return makeService(resolve);
});

export const layer = Layer.effect(ForkMcpServers, make);
