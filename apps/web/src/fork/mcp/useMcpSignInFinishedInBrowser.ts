/**
 * Finishes an MCP sign-in that the browser already completed, so the pasted address is needed only
 * when the agent runs on another machine. Mounted by upstream's `McpSignInAction`.
 */
import type { EnvironmentId, ProviderThreadId, ThreadId } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef } from "react";

import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";

/**
 * Not an address, so neither agent can act on it: Claude and Codex accept a finish without one only
 * when their own callback already took the sign-in, and refuse it otherwise.
 */
const FINISHED_IN_BROWSER = "finished in the browser on this machine";

/**
 * While `waiting`, each return to the window asks the agent whether the browser finished the
 * sign-in; if it did, `onFinished` runs. A refusal leaves the dialog waiting for the address.
 */
export function useMcpSignInFinishedInBrowser(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerThreadId: ProviderThreadId;
  readonly server: string;
  readonly waiting: boolean;
  readonly onFinished: () => void;
}) {
  const { environmentId, threadId, providerThreadId, server, waiting } = input;
  const complete = useAtomCommand(threadEnvironment.mcpSignInComplete, { reportFailure: false });
  const checking = useRef(false);
  // Read after the answer lands: the dialog may have closed or restarted meanwhile.
  const stillWaiting = useEffectEvent(() => waiting);
  const finished = useEffectEvent(() => input.onFinished());
  const check = useEffectEvent(async () => {
    if (checking.current) return;
    checking.current = true;
    const result = await complete({
      environmentId,
      input: { threadId, providerThreadId, server, callbackUrl: FINISHED_IN_BROWSER },
    });
    checking.current = false;
    if (result._tag === "Success" && stillWaiting()) finished();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the browser finishes the sign-in outside the app; returning to the window is when to check
  useEffect(() => {
    if (!waiting) return;
    const listener = () => void check();
    window.addEventListener("focus", listener);
    return () => window.removeEventListener("focus", listener);
  }, [waiting]);
}
