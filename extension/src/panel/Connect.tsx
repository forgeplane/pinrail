// Pairing from the side panel: Connect asks the app, the panel shows the
// code to compare, and waits until the person approves in the app.

import { Globe, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { startPairing, waitForPairing, type Pairing } from "../shared/pairing";

type Step =
  { kind: "ready" } | { kind: "asking" } | { kind: "waiting"; pairing: Pairing } | { kind: "ended"; message: string };

export function Connect({ port, onPaired }: { port: number; onPaired: (token: string) => void }) {
  const [step, setStep] = useState<Step>({ kind: "ready" });

  useEffect(() => {
    if (step.kind !== "waiting") return;
    const stop = new AbortController();
    waitForPairing(port, step.pairing, stop.signal).then(
      (paired) => {
        if (paired.state === "approved") onPaired(paired.token);
        else
          setStep({
            kind: "ended",
            message:
              paired.state === "denied"
                ? "The request was denied in Pinrail."
                : "The request expired before it was approved.",
          });
      },
      (error: unknown) => {
        if (!stop.signal.aborted) setStep({ kind: "ended", message: (error as Error).message });
      },
    );
    return () => stop.abort();
  }, [step, port, onPaired]);

  const connect = () => {
    setStep({ kind: "asking" });
    startPairing(port).then(
      (pairing) => setStep({ kind: "waiting", pairing }),
      (error: unknown) => setStep({ kind: "ended", message: (error as Error).message }),
    );
  };

  if (step.kind === "waiting") {
    return (
      <div className="empty-state">
        <ShieldCheck size={28} />
        <h2>Approve in Pinrail</h2>
        <p>The Pinrail app asks to connect this browser. Check that it shows this code, then click Connect there.</p>
        <p className="pairing-code" data-testid="pairing-code">
          {step.pairing.code}
        </p>
        <button type="button" className="button button-quiet" onClick={() => setStep({ kind: "ready" })}>
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div className="empty-state">
      <Globe size={28} />
      <h2>Connect this browser</h2>
      <p>See your sessions beside the page you are developing, and send your agents messages and picks.</p>
      {step.kind === "ended" ? (
        <p className="error" role="alert">
          {step.message}
        </p>
      ) : null}
      <button type="button" className="button button-primary" disabled={step.kind === "asking"} onClick={connect}>
        Connect to Pinrail
      </button>
    </div>
  );
}
