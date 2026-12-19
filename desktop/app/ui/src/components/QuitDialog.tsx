// Quitting while agents, or programs in the person's terminals, run in
// Pinrail, with Settings › General › Quitting with agents or terminals
// running at Ask: the app keeps itself open and asks here whether to leave
// them running or to stop them. Do not ask again makes the choice the
// setting. Cancel and Esc keep Pinrail open.

import { Check, SquareTerminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { inTauri } from "../api/client";
import type { Shell } from "../api/runtime";
import { shellFolder, shellProgram } from "../lib/shells";
import { AgentIcon, agentOf } from "@pinrail/agent-icons";
import { baseName } from "./NewSession";
import { Dialog } from "./Dialog";

/** The event in which the app asks, with the running agents and the
 *  terminals in which a program runs. */
const ASK_EVENT = "pinrail:quit-asked";

/** A running agent, as the app lists it. */
export type RunningAgent = { agent: string; title: string | null; folder: string };

/** What runs when the person quits. */
type Asked = { running: RunningAgent[]; terminals: Shell[] };

/** What names a running agent's session in the list. */
const nameOf = (r: RunningAgent) => r.title ?? `${agentOf(r.agent)?.label ?? r.agent} session`;

const count = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? "" : "s"}` : null);

/** What happens to the running agents and terminals when Pinrail quits. */
function said(agents: number, terminals: number): string {
  const one = agents + terminals === 1;
  const what = [count(agents, "agent"), count(terminals, "terminal")].filter(Boolean).join(" and ");
  return one
    ? `${what} is running. It keeps running after Pinrail quits, and you can open it again when you reopen Pinrail.`
    : `${what} are running. They keep running after Pinrail quits, and you can open them again when you reopen Pinrail.`;
}

/** The button that stops them. */
const stopLabel = (agents: number, terminals: number) =>
  !terminals ? "Stop agents and quit" : !agents ? "Close terminals and quit" : "Stop all and quit";

export function QuitDialog({
  running,
  terminals = [],
  onAnswer,
  onClose,
}: {
  running: RunningAgent[];
  /** the terminals in which a program runs */
  terminals?: Shell[];
  /** quit, after stopping the agents and closing the terminals with `stop`; `remember` makes it the setting */
  onAnswer: (stop: boolean, remember: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const quit = useRef<HTMLButtonElement>(null);

  const answer = async (stop: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onAnswer(stop, remember);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog labelledBy="quit-title" className="discard-dialog quit-dialog" initialFocus={quit} onClose={onClose}>
      <div className="dialog-head">
        <h2 id="quit-title">Quit Pinrail?</h2>
      </div>
      <p className="dim">{said(running.length, terminals.length)}</p>
      <ul
        className="quit-dialog-agents"
        aria-label={terminals.length ? "Running agents and terminals" : "Running agents"}
      >
        {running.map((r, i) => (
          <li key={i}>
            <AgentIcon requestedBy={r.agent} size={14} />
            <span className="truncate" title={nameOf(r)}>
              {nameOf(r)}
            </span>
            <span className="dim" title={r.folder}>
              {baseName(r.folder)}
            </span>
          </li>
        ))}
        {terminals.map((t) => (
          <li key={t.terminal}>
            <SquareTerminal size={14} aria-hidden />
            <span className="truncate mono" title={shellProgram(t)}>
              {shellProgram(t)}
            </span>
            <span className="dim" title={t.folder}>
              {shellFolder(t)}
            </span>
          </li>
        ))}
      </ul>
      {error ? <p className="notice notice-danger">{error}</p> : null}
      <div className="dialog-actions">
        <button
          type="button"
          role="checkbox"
          aria-checked={remember}
          className="quit-dialog-remember"
          onClick={() => setRemember((r) => !r)}
        >
          <span className="check-box" aria-hidden>
            {remember ? <Check size={12} strokeWidth={3} /> : null}
          </span>
          Do not ask again
        </button>
        <button type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="chrome-button button-danger" disabled={busy} onClick={() => answer(true)}>
          {stopLabel(running.length, terminals.length)}
        </button>
        <button
          ref={quit}
          type="button"
          className="chrome-button button-primary"
          disabled={busy}
          onClick={() => answer(false)}
        >
          Quit
        </button>
      </div>
    </Dialog>
  );
}

/** The quit dialog, while the app asks. Outside the app it never shows. */
export function QuitAsk() {
  const [asked, setAsked] = useState<Asked | null>(null);

  useEffect(() => {
    if (!inTauri()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      const stop = await listen<Asked>(ASK_EVENT, (event) => setAsked(event.payload));
      if (cancelled) stop();
      else unlisten = stop;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, []);

  if (!asked) return null;
  return (
    <QuitDialog
      running={asked.running}
      terminals={asked.terminals}
      onAnswer={async (stop, remember) => {
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("quit", { stop, remember });
      }}
      onClose={() => setAsked(null)}
    />
  );
}
