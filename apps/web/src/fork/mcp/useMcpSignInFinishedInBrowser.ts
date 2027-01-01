/**
 * Finishes an MCP sign-in that the browser already completed, so the pasted address is needed only
 * when the agent runs on another machine. Mounted by upstream's `McpSignInAction` and
 * `McpSignInCard`, never by T3's own gateway sign-in, which takes no finish without an address.
 */
import { useEffect, useEffectEvent, useRef } from "react";

import type { McpSignInStep } from "~/components/chat/McpSignInDialog";

/**
 * Not an address, so neither agent can act on it: Claude and Codex accept a finish without one only
 * when their own callback already took the sign-in, and refuse it otherwise.
 */
const FINISHED_IN_BROWSER = "finished in the browser on this machine";

/** The sign-in an open dialog started, which can outlive the notice it was started from. */
interface WaitingSignIn {
  readonly server: string;
  readonly complete: (callbackUrl: string) => Promise<McpSignInStep<unknown>>;
}

/**
 * While a sign-in is `waiting`, each return to the window asks the agent whether the browser
 * finished it; if it did, `onFinished` runs. A refusal leaves the dialog waiting for the address.
 */
export function useMcpSignInFinishedInBrowser(
  waiting: WaitingSignIn | null,
  onFinished: (server: string) => void,
) {
  const checking = useRef(false);
  // Read after the answer lands: the dialog may have closed or restarted meanwhile.
  const stillWaiting = useEffectEvent((signIn: WaitingSignIn) => waiting === signIn);
  const finished = useEffectEvent((server: string) => onFinished(server));
  const check = useEffectEvent(async (signIn: WaitingSignIn) => {
    if (checking.current) return;
    checking.current = true;
    const result = await signIn.complete(FINISHED_IN_BROWSER);
    checking.current = false;
    if (result.ok && stillWaiting(signIn)) finished(signIn.server);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the browser finishes the sign-in outside the app; returning to the window is when to check
  useEffect(() => {
    if (waiting === null) return;
    const listener = () => void check(waiting);
    window.addEventListener("focus", listener);
    return () => window.removeEventListener("focus", listener);
  }, [waiting]);
}
