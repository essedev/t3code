import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { Provider, Story, Thread } from "../testkit/story/Story.ts";
import type { CommandBuilder } from "../testkit/story/ThreadCommands.ts";

const promote = (threadId: ReturnType<typeof Thread.ref>): CommandBuilder => ({
  _tag: "CommandBuilder",
  label: "thread.side-chat.promote",
  threadId,
  build: (ctx, tid) =>
    Effect.succeed({
      type: "thread.side-chat.promote",
      commandId: ctx.nextCommandId("promote"),
      threadId: tid,
    }),
});

describe("Spec: Side chat promotion (fork)", () => {
  const story = Story.make({ name: "side-chat-promotion" });

  it.effect(
    "promotes a side chat once its context reached the agent, and it outlives the parent",
    () => {
      const parent = Thread.ref("promote-parent");
      const side = Thread.ref("promote-side");
      return story(
        Story.runningTurn(parent, "parent work"),
        Story.emit(Provider.turnCompleted(parent)),

        Story.when(Thread.fork(parent, side, { sideChat: true })),
        Story.when(promote(side)),
        Story.rejected("OrchestratorDispatchError", /has not had a reply yet/),
        Story.when(promote(parent)),
        Story.rejected("OrchestratorDispatchError", /is not a side chat/),

        Story.when(Thread.send(side, "what is the main thread doing?")),
        Story.call(Provider.forkThread, { threadId: side }),
        Story.succeed(Provider.forkThread),
        Story.turnStarts(side, /what is the main thread doing\?/),
        Story.when(promote(side)),
        Story.rejected("OrchestratorDispatchError", /work in progress/),
        Story.emit(Provider.turnCompleted(side)),

        Story.when(promote(side)),
        Story.shell(side, (shell) => {
          assert.deepEqual(shell.lineage, {
            parentThreadId: parent,
            relationshipToParent: "fork",
            rootThreadId: parent,
          });
        }),
        Story.when(promote(side)),
        Story.rejected("OrchestratorDispatchError", /is not a side chat/),

        Story.when(Thread.delete(parent)),
        Story.call(Provider.unloadThread, { threadId: parent }),
        Story.succeed(Provider.unloadThread),
        Story.projection(side, (p) => assert.isNull(p.thread.deletedAt)),
      );
    },
  );
});
