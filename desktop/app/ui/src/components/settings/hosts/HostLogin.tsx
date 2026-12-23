import { useEffect, useEffectEvent, useRef, useState } from "react";
import { errorMessage } from "../../../api/client";
import { runtime, type Host } from "../../../api/runtime";
import { onWindows } from "../../../lib/platform";
import { TerminalPane } from "../../terminal/TerminalPane";
import { useHostsEvery } from "./polling";

/** A terminal in the server's row that runs ssh, where the person answers
 *  what the server asks. It goes once the server is logged in, or turns
 *  out to need a key, which no answer replaces on Windows. Cancelling
 *  it, or leaving the section, stops the login, so that no prompt is left
 *  waiting. */
export function HostLogin({ host, onDone }: { host: Host; onDone: () => void }) {
  const [terminal, setTerminal] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const finished = useRef(false);
  const stopping = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { id } = host;

  useEffect(() => {
    // React's strict mode runs an effect twice, which is not leaving
    clearTimeout(stopping.current);
    runtime.loginHost(id).then(
      (opened) => setTerminal(opened.terminal),
      (e: unknown) => setProblem(errorMessage(e)),
    );
    return () => {
      stopping.current = setTimeout(() => {
        if (!finished.current) void runtime.stopLogin(id).catch(() => {});
      });
    };
  }, [id]);

  useEffect(() => {
    if (terminal) box.current?.scrollIntoView({ block: "nearest" });
  }, [terminal]);

  // the login ends when ssh exits; the server is then checked at once
  const done = useEffectEvent(() => {
    finished.current = true;
    onDone();
  });
  useHostsEvery(terminal ? 1_000 : null);
  useEffect(() => {
    if (terminal && (host.link.state === "logged_in" || host.link.needs_key) && !finished.current) done();
  }, [terminal, host]);

  return (
    <div className="host-login" role="group" aria-label={`Log in to ${host.name}`} ref={box}>
      <div className="host-login-head">
        <p>
          {onWindows ? (
            <>
              Check the server's key that <span className="mono">ssh</span> shows, and type{" "}
              <span className="mono">yes</span> to trust the server.
            </>
          ) : (
            <>
              Answer what <span className="mono">ssh</span> asks, such as a password or a two-factor code. Pinrail keeps
              the connection open, so you log in once.
            </>
          )}
        </p>
        <button type="button" className="chrome-button" onClick={() => onDone()}>
          Cancel
        </button>
      </div>
      {problem ? <p className="notice notice-danger">{problem}</p> : null}
      {terminal ? (
        <div className="host-login-terminal">
          <TerminalPane terminal={terminal} autoFocus takeControl hints={[]} />
        </div>
      ) : null}
    </div>
  );
}
