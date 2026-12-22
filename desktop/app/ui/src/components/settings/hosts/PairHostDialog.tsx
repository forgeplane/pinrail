import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host } from "../../../api/runtime";
import { Dialog } from "../../Dialog";
import { AddHostHead, type AddMode } from "./AddHostHead";
import { ServerCommand } from "./ServerCommand";
import { linkAddress } from "./format";

/** What installs Pinrail on a server to pair with a code, run there. */
const SERVER_INSTALL = "curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server";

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
  onPaired,
  onClose,
  onMode,
}: {
  /** a link pasted in the SSH field */
  link?: string;
  onPaired: (host: Host) => void;
  onClose: () => void;
  onMode: (mode: AddMode) => void;
}) {
  const [link, setLink] = useState(pasted);
  const [name, setName] = useState(() => linkAddress(pasted));
  const [named, setNamed] = useState(false);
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
    if (!named) setName(linkAddress(value));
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
            <p className="dim">Check that the server shows this code, then confirm it there.</p>
            <p className="pairing-code mono" aria-label="Pairing code">
              {pairing.code}
            </p>
            <p className="pairing-wait dim">Waiting for the server…</p>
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
                <b>Install Pinrail on the server</b>
                <ServerCommand command={SERVER_INSTALL} />
              </li>
              <li>
                <b>Print a pairing link there</b>
                <ServerCommand command="pinrail-host pair-code" />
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
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        setNamed(e.target.value !== "");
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
