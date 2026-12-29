// Picking: the Pick button in the panel's header, and under it the batch of
// picks not sent yet, each with its number, as the screenshot marks it,
// what it is, and a comment.

import { PickPill } from "@pinrail/thread";
import { Crosshair, Trash2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { PICKING, send } from "../shared/messages";
import type { Pick } from "../shared/pick";
import { copyText } from "../shared/pickMarkdown";
import { batchStore, useBatch, useMessageBoxOpen } from "./batch";
import { draftLabel } from "../shared/recording";
import { dropDrafts, useDrafts } from "./Record";
import { pickRef } from "./pills";

/** The pick's selector, or a region's size and the elements it is around. */
export function describePick(pick: Pick): string {
  if (pick.kind === "element") return pick.selector;
  const size = `Region ${Math.round(pick.rect.width)} × ${Math.round(pick.rect.height)}`;
  const around = pick.elements.map((element) => element.selector).join(", ");
  return around ? `${size}, around ${around}` : size;
}

/** Starting to pick on the active tab, and why it could not start. */
export function usePicking() {
  const [error, setError] = useState<string | null>(null);
  const [on, setOn] = useState(false);
  useEffect(() => {
    // the panel may have the keyboard while the person picks, as after a
    // press of Pick or with the caret in the message box: Escape ends
    // picking from here too, and while picking, the arrow keys walk the
    // highlight rather than move the caret
    let picking = false;
    const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (PICKING in changes) setOn((picking = changes[PICKING].newValue != null));
    };
    chrome.storage.session.onChanged.addListener(changed);
    void chrome.storage.session.get(PICKING).then((stored) => setOn((picking = stored[PICKING] != null)));
    const editable = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable);
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") void send({ type: "stop-picking" });
      if (!picking) return;
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        void send({ type: "walk-pick", to: event.key === "ArrowUp" ? "parent" : "child" });
      } else if (event.key.toLowerCase() === "c" && !event.altKey && !editable(event.target)) {
        event.preventDefault();
        void send({ type: "copy-hovered-pick" }).then((answer) => {
          if (answer.ok) void copyText(answer.markdown, document);
        });
      }
    };
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("keydown", keys, true);
      chrome.storage.session.onChanged.removeListener(changed);
    };
  }, []);
  const toggle = () => {
    if (on) return void send({ type: "stop-picking" });
    void send({ type: "start-picking" }).then((started) => setError(started.ok ? null : started.error));
  };
  return { picking: on, toggle, error, dismiss: () => setError(null) };
}

export function PickButton({ picking, onClick }: { picking: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`button pick-button ${picking ? "is-picking" : ""}`}
      aria-pressed={picking}
      onClick={onClick}
      title={
        picking
          ? "Stop picking"
          : "Pick elements on the page: click an element, or drag over a region. Cmd/Ctrl+Click or C copies context to the clipboard. Escape stops picking."
      }
    >
      <Crosshair size={14} />
      <span className="head-label">Pick</span>
    </button>
  );
}

/**
 * The picks not sent yet, over the panel while no message box shows them:
 * as pills, each with its full selector on hover, to remove one or all.
 */
export function PickBar({ error }: { error: string | null }) {
  const batch = useBatch();
  const drafts = useDrafts();
  const inBox = useMessageBoxOpen();
  const shown = batch.length > 0 && !inBox;
  const recordings = drafts.length > 0 && !inBox;
  if (!error && !shown && !recordings) return null;
  return (
    <div className="pick-bar">
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {recordings ? (
        <div className="pick-bar-head">
          <span>
            {drafts.length === 1 ? `1 recording (${draftLabel(drafts[0])})` : `${drafts.length} recordings`}. Open a
            session to send {drafts.length === 1 ? "it" : "them"} with a message.
          </span>
          <button
            type="button"
            className="button button-quiet"
            onClick={() => void dropDrafts(drafts.map((d) => d.id))}
          >
            <Trash2 size={13} />
            Clear
          </button>
        </div>
      ) : null}
      {shown ? (
        <>
          <div className="pick-bar-head">
            <span>
              {batch.length === 1 ? "1 pick" : `${batch.length} picks`}. Open a session to send{" "}
              {batch.length === 1 ? "it" : "them"} with a message.
            </span>
            <button type="button" className="button button-quiet" onClick={() => void batchStore.clear()}>
              <Trash2 size={13} />
              Clear
            </button>
          </div>
          <ul className="picks" aria-label="Picks">
            {batch.map(({ number, pick }, i) => (
              <li key={number} className="pick">
                <span
                  data-testid="pick-selector"
                  id={i === batch.length - 1 ? "selector" : undefined}
                  data-selector={describePick(pick)}
                >
                  <PickPill pick={pickRef(number, pick)} />
                </span>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Remove pick ${number}`}
                  title="Remove this pick"
                  onClick={() => void batchStore.remove(number)}
                >
                  <X size={13} />
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
