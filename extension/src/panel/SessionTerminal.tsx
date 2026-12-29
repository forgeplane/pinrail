// A session's live terminal in the side panel, when Pinrail runs its agent
// and the person let this browser attach to terminals. It takes control when
// it opens, which sizes the terminal to the panel, also from the app's
// window, which takes it back when it is clicked. Open in tab shows the same
// terminal at a tab's width.

import { runtime, type Run } from "@pinrail/client";
import { HostedTerminal } from "@pinrail/terminal/HostedTerminal";
import { useEffect, useState } from "react";
import type { SessionRef } from "../shared/originMemory";
import { PANEL_TERMINAL, registerTerminalHost } from "./terminalHost";
import "./terminal.css";

/** The session's live run, as the app's events change it: `changes` goes up with each. */
export function useLiveRun(session: SessionRef, changes: number): Run | null | undefined {
  const [run, setRun] = useState<Run | null | undefined>(undefined);
  useEffect(() => {
    let gone = false;
    runtime.runs({ state: "live", session: `${session.agent}/${session.id}` }).then(
      ({ runs }) => {
        if (!gone) setRun(runs.find((r) => r.terminal) ?? null);
      },
      () => {
        if (!gone) setRun(null);
      },
    );
    return () => {
      gone = true;
    };
  }, [session.agent, session.id, changes]);
  return run;
}

export function SessionTerminal({ terminal }: { terminal: string }) {
  registerTerminalHost();
  return (
    <div className="session-terminal" data-testid="session-terminal">
      <HostedTerminal terminal={terminal} settings={PANEL_TERMINAL} takeControl takeFreeControl />
    </div>
  );
}
