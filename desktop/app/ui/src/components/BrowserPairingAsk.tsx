// The dialog that asks the person to pair a browser extension: which
// browser asks, the code it shows, and the access it wants. The base
// access comes with pairing; the rest, such as typing into terminals, the
// person ticks one by one. The dialog closes when the request ends
// elsewhere: answered, or expired after two minutes.

import { useRef, useState } from "react";
import { api, errorMessage } from "../api/client";
import type { BrowserPairing } from "../api/types";
import { OPTIONAL_SCOPES, scopeLabel } from "../lib/browserScopes";
import { useNotice } from "../state/live";
import { Dialog } from "./Dialog";

export function BrowserPairingAsk() {
  const [pending, setPending] = useState<BrowserPairing[]>([]);

  useNotice((notice) => {
    const pairing = notice.kind === "browser_pairing" ? notice.pairing : undefined;
    if (!pairing) return;
    setPending((list) => {
      const others = list.filter((p) => p.id !== pairing.id);
      return pairing.state === "pending" ? [...others, pairing] : others;
    });
  });

  const pairing = pending[0];
  if (!pairing) return null;
  const done = () => setPending((list) => list.filter((p) => p.id !== pairing.id));
  return <PairingDialog key={pairing.id} pairing={pairing} onDone={done} />;
}

function PairingDialog({ pairing, onDone }: { pairing: BrowserPairing; onDone: () => void }) {
  const deny = useRef<HTMLButtonElement>(null);
  const optional = pairing.scopes.filter((s) => OPTIONAL_SCOPES.has(s));
  const base = pairing.scopes.filter((s) => !OPTIONAL_SCOPES.has(s));
  const [granted, setGranted] = useState(() => new Set(optional));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const answer = (send: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    send().then(onDone, (e: unknown) => {
      setBusy(false);
      setError(errorMessage(e));
    });
  };
  const connect = () =>
    answer(() => api.approvePairing(pairing.id, [...base, ...optional.filter((s) => granted.has(s))]));
  const refuse = () => answer(() => api.denyPairing(pairing.id));
  const toggle = (scope: string, on: boolean) =>
    setGranted((set) => {
      const next = new Set(set);
      if (on) next.add(scope);
      else next.delete(scope);
      return next;
    });

  return (
    <Dialog
      labelledBy="pairing-title"
      className="pairing-dialog"
      initialFocus={deny}
      closeOnBackdrop={false}
      onClose={refuse}
    >
      <div className="dialog-head">
        <h2 id="pairing-title">Connect {pairing.browser} to Pinrail?</h2>
      </div>
      <p>Check that the browser extension shows this code. If it does not, deny the request.</p>
      <p className="pairing-code" data-testid="pairing-code" aria-label={`Code ${pairing.code.split("").join(" ")}`}>
        {pairing.code}
      </p>
      <p className="dim">The extension will be able to:</p>
      <ul className="pairing-scopes">
        {base.map((scope) => (
          <li key={scope}>{scopeLabel(scope)}</li>
        ))}
      </ul>
      {optional.length ? (
        <fieldset className="pairing-optional">
          <legend className="dim">And, if you allow it:</legend>
          {optional.map((scope) => (
            <label key={scope} className="pairing-option">
              <input
                type="checkbox"
                checked={granted.has(scope)}
                onChange={(event) => toggle(scope, event.target.checked)}
              />
              {scopeLabel(scope)}
            </label>
          ))}
        </fieldset>
      ) : null}
      {error ? (
        <p className="pairing-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="dialog-actions">
        <button ref={deny} type="button" className="chrome-button" disabled={busy} onClick={refuse}>
          Deny
        </button>
        <button type="button" className="chrome-button button-primary" disabled={busy} onClick={connect}>
          Connect
        </button>
      </div>
    </Dialog>
  );
}
