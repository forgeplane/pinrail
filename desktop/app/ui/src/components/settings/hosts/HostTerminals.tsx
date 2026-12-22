import { SquareTerminal } from "lucide-react";
import { useState } from "react";
import { ApiError, errorMessage } from "../../../api/client";
import { runtime, type Shell } from "../../../api/runtime";
import { age } from "../../../lib/format";
import { currentFolder, shellLabel, showTerminal } from "../../../lib/shells";
import { CloseTerminalDialog } from "../../terminal/CloseTerminalDialog";
import { short } from "../../welcome/names";
import { SettingsGroup } from "../layout";
import { CloseAllDialog } from "./CloseAllDialog";
import { useShowMore } from "./useShowMore";

/** The person's terminals open on a host, for its page; nothing when there
 *  are none. Clicking one closes Settings and shows it in the panel, and
 *  Close ends it, after asking when a program runs in it. */
export function HostTerminals({
  name,
  shells,
  onReload,
  onLeave,
}: {
  name: string;
  shells: Shell[];
  /** reads the terminals of every host again */
  onReload: () => Promise<Shell[]>;
  onLeave: () => void;
}) {
  // the terminals being closed
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  // the one whose program the person is asked about
  const [asking, setAsking] = useState<Shell | null>(null);
  const [askingAll, setAskingAll] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { shown, more } = useShowMore(shells);

  const end = async (ending: Shell[]) => {
    const ids = ending.map((s) => s.terminal);
    setProblem(null);
    setClosing((current) => new Set([...current, ...ids]));
    const results = await Promise.allSettled(ids.map((id) => runtime.closeShell(id)));
    const failed = results.find(
      // one that ended by itself meanwhile is closed
      (r) => r.status === "rejected" && !(r.reason instanceof ApiError && r.reason.status === 404),
    ) as PromiseRejectedResult | undefined;
    if (failed) setProblem(errorMessage(failed.reason));
    await onReload().catch(() => {});
    setClosing((current) => new Set([...current].filter((id) => !ids.includes(id))));
  };
  const close = async (shell: Shell) => {
    // what runs now: a program may have started since the last read
    const fresh = await onReload().catch(() => null);
    const current = fresh ? fresh.find((s) => s.terminal === shell.terminal) : shell;
    if (current?.busy) setAsking(current);
    else if (current) await end([current]);
  };

  if (!shells.length && !problem) return null;
  return (
    <SettingsGroup
      caption="Terminals"
      action={
        shells.length > 1 ? (
          <button type="button" className="chrome-button settings-caption-action" onClick={() => setAskingAll(true)}>
            Close all…
          </button>
        ) : null
      }
    >
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      <ul className="host-page-list" aria-label={`Terminals on ${name}`}>
        {shown.map((shell) => {
          const label = shellLabel(shell);
          const busy = closing.has(shell.terminal);
          return (
            <li key={shell.terminal} className="host-run-row">
              <button
                type="button"
                className="host-page-item host-run"
                onClick={() => {
                  onLeave();
                  // once Settings has closed, and given the focus back
                  setTimeout(() => showTerminal(shell));
                }}
              >
                <SquareTerminal size={18} aria-hidden />
                <span className="host-agent-text">
                  <span className="host-agent-name truncate">{label}</span>
                  <span className="host-agent-note truncate" title={currentFolder(shell)}>
                    {short(currentFolder(shell))}, for {age(shell.started_at)}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="chrome-button"
                aria-label={`Close the terminal ${label}`}
                disabled={busy}
                onClick={() => void close(shell)}
              >
                {busy ? "Closing…" : "Close"}
              </button>
            </li>
          );
        })}
      </ul>
      {more}
      {asking ? (
        <CloseTerminalDialog
          shell={asking}
          onClose={() => setAsking(null)}
          onConfirm={() => {
            setAsking(null);
            void end([asking]);
          }}
        />
      ) : null}
      {askingAll ? (
        <CloseAllDialog
          name={name}
          shells={shells}
          onClose={() => setAskingAll(false)}
          onConfirm={() => {
            setAskingAll(false);
            void end(shells);
          }}
        />
      ) : null}
    </SettingsGroup>
  );
}
