// A session's live terminal in the side panel, when Pinrail runs its agent
// and the person let this browser attach to terminals. The panel watches at
// first: typing or a click takes control, which sizes the terminal to the
// panel. A session the panel started takes control at once, so that its
// terminal fits the panel. Open in tab shows the same terminal at a tab's
// width.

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

export function SessionTerminal({
  terminal,
  autoFocus = false,
  takeControl = false,
}: {
  terminal: string;
  autoFocus?: boolean;
  takeControl?: boolean;
}) {
  registerTerminalHost();
  return (
    <div className="session-terminal" data-testid="session-terminal">
      <HostedTerminal terminal={terminal} settings={PANEL_TERMINAL} autoFocus={autoFocus} takeControl={takeControl} />
    </div>
  );
}
