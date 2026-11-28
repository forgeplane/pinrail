// The Pick button and the last element picked on the page.

import { useEffect, useState } from "react";
import { LAST_PICK, send } from "../shared/messages";
import type { Pick } from "../shared/pick";

/** The pick's selector, or a region's size and the elements it is around. */
export function describePick(pick: Pick): string {
  if (pick.kind === "element") return pick.selector;
  const size = `Region ${Math.round(pick.rect.width)} × ${Math.round(pick.rect.height)}`;
  const around = pick.elements.map((element) => element.selector).join(", ");
  return around ? `${size}, around ${around}` : size;
}

export function PickBar() {
  const [pick, setPick] = useState<Pick | undefined>();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes[LAST_PICK]) setPick(changes[LAST_PICK].newValue as Pick | undefined);
    };
    chrome.storage.session.onChanged.addListener(changed);
    void chrome.storage.session.get(LAST_PICK).then((stored) => setPick(stored[LAST_PICK] as Pick | undefined));
    // the panel has the keyboard after a press of Pick, so Escape ends picking from here too
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") void send({ type: "stop-picking" });
    };
    document.addEventListener("keydown", escape);
    return () => {
      chrome.storage.session.onChanged.removeListener(changed);
      document.removeEventListener("keydown", escape);
    };
  }, []);

  const start = () =>
    void send({ type: "start-picking" }).then((started) => setError(started.ok ? null : started.error));

  return (
    <div className="pick-bar">
      <button type="button" className="button" onClick={start} title="Pick an element or drag over a region">
        Pick
      </button>
      {error ? (
        <span className="error" role="alert">
          {error}
        </span>
      ) : pick ? (
        <code className="pick-selector" data-testid="last-pick" id="selector">
          {describePick(pick)}
        </code>
      ) : (
        <span className="muted">Click an element or drag over a region. Escape ends picking.</span>
      )}
    </div>
  );
}
