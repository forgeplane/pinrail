import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host } from "../../../api/runtime";
import { Dialog } from "../../Dialog";
import { AddHostHead, type AddMode } from "./AddHostHead";
import { Segmented, type SegmentedOption } from "../controls";
import { pairCodeCommand, serverInstallCommand } from "./format";
import { ServerCommand } from "./ServerCommand";

type System = "unix" | "windows";

const SYSTEMS: SegmentedOption<System>[] = [
  { value: "unix", label: "Linux or macOS" },
  { value: "windows", label: "Windows" },
];

/** Stops the pairing by code that `unfinished` holds, if any. */
function stopPairing(unfinished: { current: string | null }) {
  const id = unfinished.current;
  unfinished.current = null;
  if (id) void runtime.cancelHostPairing(id).catch(() => {});
}

/** Add a server by pairing with a code: the person runs `pinrail-host
 *  pair-code` on the server and pastes the link it prints. Both sides then
 *  show the same code, and the server is added once the person confirms it
 *  there. */
export function PairHostDialog({
  link: pasted = "",
  windows: startsOnWindows = false,
  onPaired,
  onClose,
  onMode,
}: {
  /** a link pasted in the SSH field */
  link?: string;
  /** shows the commands for Windows first, as for a Windows server to pair again */
  windows?: boolean;
  onPaired: (host: Host) => void;
  onClose: () => void;
  onMode: (mode: AddMode) => void;
}) {
  const [link, setLink] = useState(pasted);
  const [name, setName] = useState("");
  const [system, setSystem] = useState<System>(startsOnWindows ? "windows" : "unix");
  const windows = system === "windows";
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // the pairing that waits for the person at the server
  const [pairing, setPairing] = useState<{ id: string; code: string } | null>(null);
  const paired = useEffectEvent(onPaired);
  // the pairing to stop if the dialog goes away before it ends, also one
  // whose start returns after that
  const unfinished = useRef<string | null>(null);
  const gone = useRef(false);
  const stop = () => stopPairing(unfinished);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      stopPairing(unfinished);
    };
  }, []);

  useEffect(() => {
    if (!pairing) return;
    let stopped = false;
    void (async () => {
      try {
        for (;;) {
          const now = await runtime.hostPairing(pairing.id);
          if (stopped) return;
          if (now.state === "waiting") continue;
          unfinished.current = null;
          if (now.state === "paired") return paired(now.host);
          setProblem(
            now.state === "refused"
              ? "The server did not confirm the code. Run pinrail-host pair-code there again for a new link."
              : now.message,
          );
          setLink("");
          setPairing(null);
          return;
        }
      } catch (e) {
        if (stopped) return;
        stop();
        setProblem(errorMessage(e));
        setPairing(null);
      }
    })();
    return () => {
      stopped = true;
    };
  }, [pairing]);

  const close = () => {
    stop();
    onClose();
  };
  const changeLink = (value: string) => {
    setLink(value);
    setProblem(null);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!link.trim() || busy) return;
    setBusy(true);
    try {
      const started = await runtime.startHostPairing(link.trim(), name.trim() || undefined);
      unfinished.current = started.id;
      if (gone.current) return stop();
      setPairing({ id: started.id, code: started.code });
    } catch (e) {
      setProblem(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog labelledBy="add-host-title" className="host-dialog add-host-dialog" onClose={close}>
      <form onSubmit={(e) => void submit(e)}>
        <AddHostHead mode="code" onMode={onMode} disabled={busy || !!pairing} />
        {pairing ? (
          <>
            <p className="dim">Check that the server shows this code, then type y there and press Enter.</p>
            <p className="pairing-code mono" aria-label="Pairing code">
              {pairing.code}
            </p>
            <p className="pairing-wait dim">Waiting for you to confirm on the server…</p>
            <div className="dialog-actions">
              <button type="button" className="chrome-button" onClick={close}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <>
            <ol className="pairing-steps">
              <li>
                <div className="pairing-step-head">
                  <b>Install Pinrail on the server</b>
                  <Segmented label="The server's system" value={system} options={SYSTEMS} onChange={setSystem} />
                </div>
                <ServerCommand command={serverInstallCommand(windows)} />
                {windows ? <span className="host-field-help">Run it in PowerShell as an administrator.</span> : null}
              </li>
              <li>
                <b>Print a pairing link there</b>
                <ServerCommand command={pairCodeCommand(windows)} />
              </li>
              <li>
                <label className="host-field">
                  <b>Paste the pairing link</b>
                  <input
                    className="settings-input mono"
                    aria-label="Pairing link"
                    placeholder="pinrail://pair?…"
                    value={link}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    onChange={(e) => changeLink(e.target.value)}
                  />
                </label>
                {link.trim() ? (
                  <label className="host-field">
                    <span className="host-field-label">Name</span>
                    <input
                      className="settings-input"
                      placeholder="The machine's name"
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        setProblem(null);
                      }}
                    />
                  </label>
                ) : null}
              </li>
            </ol>
            {problem ? <p className="notice notice-danger">{problem}</p> : null}
            <div className="dialog-actions">
              <button type="button" className="chrome-button" onClick={close}>
                Cancel
              </button>
              <button type="submit" className="chrome-button button-primary" disabled={!link.trim() || busy}>
                {busy ? "Connecting…" : "Pair"}
              </button>
            </div>
          </>
        )}
      </form>
    </Dialog>
  );
}
