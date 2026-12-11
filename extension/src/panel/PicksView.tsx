// The Picks tab: every pick sent from the session, under the message it
// went with, newest first. Each shows whether its element changed since it
// was sent, the element as sent and as it is now, and what can be done with
// it: reply about it, copy its context, or show it on the page.

import { withoutAttachments, type SentPick } from "@pinrail/client";
import { Check, ChevronRight, Copy, Crosshair, ExternalLink, RefreshCw, Reply, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { pageKey, type PickShown } from "../shared/markers";
import { send } from "../shared/messages";
import type { SessionRef } from "../shared/originMemory";
import { copyText, formatPickMarkdown } from "../shared/pickMarkdown";
import { allowCapture } from "./sendPicks";
import { useActiveTab } from "./useTab";
import { STATUS_LABEL, fileUrl, statusOf, type Note, type PickBatch } from "./sentPicks";

/** A short time of day, or the date for an earlier day. */
function when(at: string): string {
  const date = new Date(at);
  const today = new Date().toDateString() === date.toDateString();
  return today
    ? date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

/** The words of a message, without its tags and the files sent with it, cut to a line. */
function excerpt(text: string): string {
  const words = withoutAttachments(text)
    .replace(/<pinrail-(pick|recording)\b[^>]*>(.*?)<\/pinrail-\1>/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
  return words.length > 60 ? `${words.slice(0, 59)}…` : words;
}

/** The batches with only the picks of the pages `keep` accepts, leaving out those with none. */
function only(batches: PickBatch[], keep: (key: string | null) => boolean): PickBatch[] {
  return batches
    .map((b) => ({ ...b, picks: b.picks.filter((p) => keep(p.page?.url ? pageKey(p.page.url) : null)) }))
    .filter((b) => b.picks.length);
}

/** Shows the page in its open tab, or opens it in a new one. */
async function openPage(url: string) {
  const key = pageKey(url);
  const open = (await chrome.tabs.query({})).find((t) => t.url && pageKey(t.url) === key);
  if (open?.id === undefined) {
    await chrome.tabs.create({ url });
    return;
  }
  await chrome.tabs.update(open.id, { active: true });
  await chrome.windows.update(open.windowId, { focused: true });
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
  const tab = useActiveTab();
  // none when the panel is not beside a web page, as when it is open in a tab of its own
  const here = tab?.origin ? pageKey(tab.url) : null;
  const count = batches.reduce((n, b) => n + b.picks.length, 0);
  const onPage = useMemo(() => only(batches, (key) => key === here), [batches, here]);
  const hereCount = onPage.reduce((n, b) => n + b.picks.length, 0);
  // the other pages, in the order of their latest picks
  const elsewhere = useMemo(() => {
    const pages = new Map<string, { url: string; title: string; batches: PickBatch[] }>();
    for (const batch of only(batches, (key) => key !== here)) {
      for (const pick of batch.picks) {
        const url = pick.page?.url ?? "";
        const key = url ? pageKey(url) : "";
        if (!pages.has(key)) pages.set(key, { url, title: pick.page?.title || url || "Unknown page", batches: [] });
      }
      for (const [key, page] of pages) {
        const picks = batch.picks.filter((p) => (p.page?.url ? pageKey(p.page.url) : "") === key);
        if (picks.length) page.batches.push({ ...batch, picks });
      }
    }
    return [...pages.values()];
  }, [batches, here]);
  const checked = onPage
    .flatMap((b) => b.picks)
    .map((p) => (p.checked as { at?: string } | undefined)?.at)
    .filter((at): at is string => !!at)
    .sort()
    .at(-1);

  useEffect(() => {
    if (!highlight) return;
    const row = document.getElementById(`pick-${highlight}`);
    const folded = row?.closest("details");
    if (folded) folded.open = true;
    row?.scrollIntoView({ block: "center" });
  }, [highlight]);

  const list = (shown: PickBatch[], checkedAt?: string) =>
    shown.map((batch, i) => (
      <div key={batch.batch} className="picks-batch">
        <div className="picks-batch-head">
          <span className="picks-batch-what">
            {when(batch.at)}
            {batch.message ? ` · “${excerpt(batch.message.text)}”` : null}
          </span>
          {i === 0 && checkedAt ? <span>checked {when(checkedAt)}</span> : null}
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
    ));

  return (
    <section className="picks-view" aria-label="Sent picks">
      <div className="picks-head">
        <strong>Sent picks</strong>
        <span className="picks-count">{count}</span>
        <button
          type="button"
          className="picks-check"
          disabled={checking || !hereCount}
          title={
            hereCount
              ? `Checks the ${hereCount === 1 ? "pick" : `${hereCount} picks`} on this page`
              : "No picks were sent from this page"
          }
          onClick={onCheck}
        >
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
        {here ? (
          <div className="picks-page" aria-label="This page">
            <div className="picks-page-head">
              <span>This page</span>
              <span className="picks-count">{hereCount}</span>
            </div>
            {hereCount ? list(onPage, checked) : <p className="picks-empty">No picks were sent from this page.</p>}
          </div>
        ) : null}
        {elsewhere.map((page) => (
          <details
            key={page.url}
            className="picks-page picks-other"
            aria-label={`Picks on ${page.title}`}
            open={here ? undefined : true}
          >
            <summary className="picks-page-head">
              <ChevronRight size={13} aria-hidden className="picks-fold" />
              <span className="picks-page-title" title={page.url}>
                {page.title}
              </span>
              <span className="picks-count">{page.batches.reduce((n, b) => n + b.picks.length, 0)}</span>
              {page.url ? (
                <button
                  type="button"
                  className="picks-open"
                  onClick={(event) => {
                    event.preventDefault();
                    void openPage(page.url);
                  }}
                >
                  <ExternalLink size={12} aria-hidden />
                  Open page
                </button>
              ) : null}
            </summary>
            <span className="picks-page-url">{page.url}</span>
            {list(page.batches)}
          </details>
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
