// The Picks tab: every pick sent from the session, under the message it
// went with, newest first. Each shows whether its element changed since it
// was sent, the element as sent and as it is now, and what can be done with
// it: reply about it, copy its context, or show it on the page.

import type { SentPick } from "@pinrail/client";
import { Check, Copy, Crosshair, RefreshCw, Reply, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import type { PickShown } from "../shared/markers";
import { send } from "../shared/messages";
import type { SessionRef } from "../shared/originMemory";
import { copyText, formatPickMarkdown } from "../shared/pickMarkdown";
import { allowCapture } from "./sendPicks";
import { STATUS_LABEL, fileUrl, statusOf, type Note, type PickBatch } from "./sentPicks";

/** A short time of day, or the date for an earlier day. */
function when(at: string): string {
  const date = new Date(at);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** The words of a message, without its tags, cut to a line. */
function excerpt(text: string): string {
  const words = text
    .replace(/<pinrail-(pick|recording)\b[^>]*>(.*?)<\/pinrail-\1>/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
  return words.length > 60 ? `${words.slice(0, 59)}…` : words;
}

export function PicksView({
  session,
  batches,
  base,
  checking,
  note,
  onCheck,
  onAllowed,
  highlight,
  onReply,
}: {
  session: SessionRef;
  batches: PickBatch[];
  base: string;
  checking: boolean;
  note: Note | null;
  onCheck: () => void;
  onAllowed: () => void;
  /** the pick a pill opened, which the tab scrolls to */
  highlight: string | null;
  onReply: (pick: SentPick) => void;
}) {
  const count = batches.reduce((n, b) => n + b.picks.length, 0);
  const checked = batches
    .flatMap((b) => b.picks)
    .map((p) => (p.checked as { at?: string } | undefined)?.at)
    .filter((at): at is string => !!at)
    .sort()
    .at(-1);

  useEffect(() => {
    if (highlight) document.getElementById(`pick-${highlight}`)?.scrollIntoView({ block: "center" });
  }, [highlight]);

  return (
    <section className="picks-view" aria-label="Sent picks">
      <div className="picks-head">
        <strong>Sent picks</strong>
        <span className="picks-count">{count}</span>
        <button type="button" className="picks-check" disabled={checking} onClick={onCheck}>
          <RefreshCw size={13} aria-hidden className={checking ? "is-spinning" : undefined} />
          {checking ? "Checking…" : "Check again"}
        </button>
      </div>
      {note ? (
        <p className={note.permission ? "notice notice-warning" : "notice"} role="status">
          <TriangleAlert size={14} />
          <span>{note.text}</span>
          {note.permission ? (
            <button type="button" className="button" onClick={() => void allowCapture().then(onAllowed)}>
              Allow screenshots
            </button>
          ) : null}
        </p>
      ) : null}
      <div className="picks-list">
        {batches.map((batch, i) => (
          <div key={batch.batch} className="picks-batch">
            <div className="picks-batch-head">
              <span className="picks-batch-what">
                {when(batch.at)}
                {batch.message ? ` · “${excerpt(batch.message.text)}”` : null}
              </span>
              {i === 0 && checked ? <span>checked {when(checked)}</span> : null}
            </div>
            <ol className="picks-card">
              {batch.picks.map((pick) => (
                <PickRow
                  key={pick.id}
                  pick={pick}
                  session={session}
                  base={base}
                  highlighted={pick.id === highlight}
                  onReply={onReply}
                />
              ))}
            </ol>
          </div>
        ))}
      </div>
    </section>
  );
}

function PickRow({
  pick,
  session,
  base,
  highlighted,
  onReply,
}: {
  pick: SentPick;
  session: SessionRef;
  base: string;
  highlighted: boolean;
  onReply: (pick: SentPick) => void;
}) {
  const [copied, setCopied] = useState(false);
  const [missing, setMissing] = useState<PickShown | null>(null);
  const status = statusOf(pick);
  const what = pick.selector ?? "Region";

  const copy = () => {
    void copyText(formatPickMarkdown(pick), document).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    });
  };

  const show = () => {
    if (!pick.page?.url || !pick.rect) return;
    void send({
      type: "show-pick",
      url: pick.page.url,
      marker: { number: pick.number, selector: pick.selector ?? null, rect: pick.rect },
    }).then((shown) => setMissing(shown === "shown" ? null : shown));
  };

  return (
    <li id={`pick-${pick.id}`} className={`picks-row ${highlighted ? "is-highlighted" : ""}`} data-testid="sent-pick">
      <div className="picks-row-head">
        <span className="pick-number" aria-hidden>
          {pick.number}
        </span>
        <code className="pick-selector" title={what}>
          {what}
        </code>
        <span className={`pick-status is-${status}`}>{STATUS_LABEL[status]}</span>
      </div>
      {pick.comment ? <p className="picks-comment">{pick.comment}</p> : null}
      <PickShots pick={pick} session={session} base={base} />
      <div className="picks-actions">
        <button type="button" onClick={() => onReply(pick)} aria-label={`Reply about pick ${pick.number}`}>
          <Reply size={12} aria-hidden />
          Reply
        </button>
        <button type="button" onClick={copy} aria-label={`Copy pick ${pick.number} context`}>
          {copied ? <Check size={12} aria-hidden /> : <Copy size={12} aria-hidden />}
          {copied ? "Copied" : "Copy"}
        </button>
        <button
          type="button"
          onClick={show}
          disabled={!pick.page?.url || !pick.rect}
          aria-label={`Show pick ${pick.number} on the page`}
        >
          <Crosshair size={12} aria-hidden />
          Show on page
        </button>
      </div>
      {missing ? (
        <p className="picks-missing" role="status">
          {missing === "gone"
            ? "The page does not have this element now."
            : `Open ${pick.page?.url ?? "the page it was sent from"} to see it.`}
        </p>
      ) : null}
    </li>
  );
}

/** How much wider than tall an element is before its two pictures go one
 *  above the other, so that each keeps the panel's width. */
const WIDE = 4;

/** The element as sent and as it is now, side by side, or one above the
 *  other for a wide element. */
export function PickShots({ pick, session, base }: { pick: SentPick; session: SessionRef; base: string }) {
  const before = fileUrl(base, session, pick.screenshot);
  const after = fileUrl(base, session, (pick.checked as { screenshot?: string | null } | undefined)?.screenshot);
  const wide = !!pick.rect && pick.rect.width > pick.rect.height * WIDE;
  if (!before && !after) return null;
  return (
    <div className={`picks-shots${wide ? " is-wide" : ""}`}>
      <figure>
        <figcaption>As sent</figcaption>
        {before ? (
          <img src={before} alt={`Pick ${pick.number} as sent`} />
        ) : (
          <span className="picks-none">No screenshot</span>
        )}
      </figure>
      <figure>
        <figcaption>Now</figcaption>
        {after ? (
          <img src={after} alt={`Pick ${pick.number} now`} />
        ) : (
          <span className="picks-none">{statusOf(pick) === "gone" ? "Not on the page" : "Not checked yet"}</span>
        )}
      </figure>
    </div>
  );
}
