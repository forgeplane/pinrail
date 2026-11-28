// The Pick button and the batch of picks not sent yet: each with its
// number, as the screenshot marks it, what it is, and a comment.

import { useEffect, useState } from "react";
import { send } from "../shared/messages";
import type { Pick } from "../shared/pick";
import { batchStore, useBatch } from "./batch";

/** The pick's selector, or a region's size and the elements it is around. */
export function describePick(pick: Pick): string {
  if (pick.kind === "element") return pick.selector;
  const size = `Region ${Math.round(pick.rect.width)} × ${Math.round(pick.rect.height)}`;
  const around = pick.elements.map((element) => element.selector).join(", ");
  return around ? `${size}, around ${around}` : size;
}

export function PickBar() {
  const batch = useBatch();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    // the panel has the keyboard after a press of Pick, so Escape ends picking from here too
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") void send({ type: "stop-picking" });
    };
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, []);

  const start = () =>
    void send({ type: "start-picking" }).then((started) => setError(started.ok ? null : started.error));

  return (
    <div className="pick-bar">
      <div className="pick-bar-head">
        <button type="button" className="button" onClick={start} title="Pick an element or drag over a region">
          Pick
        </button>
        {error ? (
          <span className="error" role="alert">
            {error}
          </span>
        ) : batch.length ? (
          <>
            <span className="muted">
              {batch.length === 1 ? "1 pick" : `${batch.length} picks`}, sent with your next message
            </span>
            <button type="button" className="button button-quiet" onClick={() => void batchStore.clear()}>
              Clear
            </button>
          </>
        ) : (
          <span className="muted">Click an element or drag over a region. Escape ends picking.</span>
        )}
      </div>
      {batch.length ? (
        <ol className="picks" aria-label="Picks">
          {batch.map(({ number, comment, pick }, i) => (
            <li key={number} className="pick">
              <span className="pick-number" aria-hidden>
                {number}
              </span>
              <div className="pick-body">
                <code
                  className="pick-selector"
                  data-testid="pick-selector"
                  id={i === batch.length - 1 ? "selector" : undefined}
                  title={describePick(pick)}
                >
                  {describePick(pick)}
                </code>
                {pick.kind === "element" && pick.component?.names.length ? (
                  <span className="pick-component muted">
                    {pick.component.names[0]}
                    {pick.component.file ? ` · ${pick.component.file.split("/").pop()}` : ""}
                  </span>
                ) : null}
                <input
                  className="pick-comment"
                  aria-label={`Comment on pick ${number}`}
                  placeholder="What to change"
                  value={comment}
                  onChange={(event) => void batchStore.comment(number, event.target.value)}
                />
              </div>
              <button
                type="button"
                className="button button-quiet pick-remove"
                aria-label={`Remove pick ${number}`}
                onClick={() => void batchStore.remove(number)}
              >
                ×
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
