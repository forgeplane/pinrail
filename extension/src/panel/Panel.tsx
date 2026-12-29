// The side panel: it finds the Pinrail app, pairs with it once, and then
// shows the sessions and the one the person opens. The Pick bar is there
// in every state, since picking needs no pairing.

import { ApiError, api } from "@pinrail/client";
import { useCallback, useEffect, useState } from "react";
import { probe, savedPort } from "../shared/app";
import { connectClient, saveToken, savedConnection, type Connection } from "../shared/connection";
import { watchApp } from "../shared/watchApp";
import { ClearMarkersButton } from "./ClearMarkers";
import { Connect } from "./Connect";
import { PickBar, PickButton, usePicking } from "./PickBar";
import { RecordButton, useRecording } from "./Record";
import { RefreshCw, Unplug } from "lucide-react";
import { Sessions } from "./Sessions";
import { SettingsMenu } from "./SettingsMenu";
import { ThemeToggle } from "./ThemeToggle";

type State =
  | { kind: "checking" }
  | { kind: "offline"; error: string; port: number }
  | { kind: "unpaired"; connection: Connection }
  | { kind: "paired"; connection: Connection; version: string; scopes: string[] };

export function Panel() {
  const [state, setState] = useState<State>({ kind: "checking" });
  const picking = usePicking();
  const recording = useRecording();

  const check = useCallback(async () => {
    const connection = await savedConnection();
    const found = await probe(connection.port);
    if (!found.ok) return setState({ kind: "offline", error: found.error, port: connection.port });
    connectClient(connection);
    if (!connection.token) return setState({ kind: "unpaired", connection });
    try {
      // the token, checked: the person may have removed this browser in the app
      const { scopes } = await api.currentBrowserExtension();
      setState({ kind: "paired", connection, version: found.info.version, scopes });
    } catch (error) {
      if (!(error instanceof ApiError && (error.status === 401 || error.status === 403))) throw error;
      await saveToken(null);
      setState({ kind: "unpaired", connection: { ...connection, token: null } });
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  // the app may quit or start while the panel is open
  const up = state.kind === "checking" ? null : state.kind !== "offline";
  useEffect(() => {
    if (up === null) return;
    return watchApp({ up, port: savedPort, changed: () => void check() });
  }, [up, check]);

  /** The app no longer takes the token: the person removed this browser. */
  const lost = useCallback(
    (error: unknown) => {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
        void saveToken(null).then(check);
        return true;
      }
      return false;
    },
    [check],
  );

  const paired = useCallback((token: string) => void saveToken(token).then(check), [check]);

  const status =
    state.kind === "checking"
      ? { label: "Connecting…", full: "Looking for the Pinrail app…" }
      : state.kind === "offline"
        ? { label: "Offline", full: state.error }
        : state.kind === "unpaired"
          ? { label: "Not connected", full: "This browser is not connected to Pinrail." }
          : { label: "Connected", full: `Connected to Pinrail ${state.version} on port ${state.connection.port}.` };

  return (
    <div className="panel">
      <header className="panel-head">
        <span className="panel-title">Pinrail</span>
        <span className="panel-status" id="status" data-state={state.kind} title={status.full}>
          <span className="status-dot" aria-hidden />
          <span className="status-label">{status.label}</span>
        </span>
        {state.kind !== "offline" ? <ClearMarkersButton /> : null}
        {state.kind !== "offline" ? <PickButton picking={picking.picking} onClick={picking.toggle} /> : null}
        {state.kind !== "offline" ? <RecordButton recording={recording.recording} onClick={recording.toggle} /> : null}
        <ThemeToggle />
        <SettingsMenu />
      </header>
      <PickBar error={picking.error ?? recording.error} />
      {state.kind === "offline" ? (
        <div className="empty-state">
          <Unplug size={28} />
          <h2>Pinrail is not running</h2>
          <p>{state.error} Open the Pinrail app on this computer, then try again.</p>
          <p>
            If Pinrail uses another port, set it in the{" "}
            <a href="options.html" target="_blank" rel="noreferrer">
              extension's options
            </a>
            .
          </p>
          <button type="button" className="button" onClick={() => void check()}>
            <RefreshCw size={13} />
            Try again
          </button>
        </div>
      ) : null}
      {state.kind === "unpaired" ? <Connect port={state.connection.port} onPaired={paired} /> : null}
      {state.kind === "paired" ? (
        <Sessions
          onLost={lost}
          canAttach={state.scopes.includes("terminals:attach")}
          canAnswer={state.scopes.includes("questions:answer")}
          canRun={state.scopes.includes("runs:control")}
          canAddItems={state.scopes.includes("items:write")}
        />
      ) : null}
    </div>
  );
}
