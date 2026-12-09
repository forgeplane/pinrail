// The picks last sent from a session, as their markers on the page show
// them: Check again takes each element's part of a new screenshot and shows
// it beside the one sent, or says that the element is gone. A reply on a
// pick sends the agent a message about it.

import { api, serverUrl, type SentPick } from "@pinrail/client";
import { Check, ChevronDown, ChevronRight, Copy, RefreshCw, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { send } from "../shared/messages";
import type { SessionRef } from "../shared/originMemory";
import { copyText, formatPickMarkdown } from "../shared/pickMarkdown";
import { cropped } from "./feedback";
import { allowCapture } from "./sendPicks";

/** A session file's address, from its path, for an image to show. */
function fileUrl(base: string, session: SessionRef, path: string | null | undefined): string | null {
  if (!path) return null;
  const name = path.split(/[\\/]/).pop()!;
  return `${base}/api/v1/sessions/${encodeURIComponent(session.agent)}/${encodeURIComponent(session.id)}/files/${encodeURIComponent(name)}`;
}

const stamp = () => new Date().toISOString().replace(/\D/g, "").slice(0, 14);

export function SentPicks({ session, changes }: { session: SessionRef; changes: number }) {
  const [picks, setPicks] = useState<SentPick[]>([]);
  const [base, setBase] = useState("");
  const [open, setOpen] = useState(false);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<{ text: string; permission?: boolean } | null>(null);
  const [loaded, setLoaded] = useState(0);

  useEffect(() => {
    void serverUrl().then(setBase);
    let gone = false;
    api.picks(session.agent, session.id).then(
      ({ picks }) => {
        if (!gone) setPicks(picks);
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, [session.agent, session.id, changes, loaded]);

  if (!picks.length) return null;

  const checkAgain = async () => {
    setChecking(true);
    setOpen(true);
    setNote(null);
    try {
      const located = await send({ type: "locate-markers" });
      if (!located) {
        setNote({ text: "Open the page the picks were sent from, then check again." });
        return;
      }
      const captured = await send({ type: "capture", withoutMarkers: true });
      const at = new Date().toISOString();
      const when = stamp();
      for (const pick of picks) {
        const where = located.picks.find((p) => p.number === pick.number);
        if (!where) continue;
        let screenshot: string | null = null;
        if (captured.ok && where.rect) {
          const crop = await cropped(captured.dataUrl, {
            kind: "region",
            elements: [],
            rect: where.rect,
            scroll: { x: 0, y: 0 },
            viewport: located.viewport,
            device_pixel_ratio: located.device_pixel_ratio,
            page: { url: "", title: "" },
          });
          if (crop) {
            const file = new File([crop], `pick-${when}-${pick.number}-again.png`, { type: "image/png" });
            screenshot = (await api.saveSessionFile(session.agent, session.id, file)).path;
          }
        }
        await api.updatePick(session.agent, session.id, pick.id, { checked: { at, screenshot, lost: where.lost } });
      }
      if (!captured.ok)
        setNote({
          text: captured.needsPermission
            ? "Pinrail checked where each element is, without a screenshot: Chrome lets it capture a tab only with your permission."
            : captured.error,
          permission: captured.needsPermission,
        });
      setLoaded((n) => n + 1);
    } finally {
      setChecking(false);
    }
  };

  const clear = () => {
    const url = picks[0]?.page?.url;
    if (url) void send({ type: "clear-markers", url });
    setPicks([]);
  };

  return (
    <section className="sent-picks" aria-label="Sent picks">
      <div className="sent-picks-head">
        <button type="button" className="sent-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          Sent picks ({picks.length})
        </button>
        <button type="button" className="button" disabled={checking} onClick={() => void checkAgain()}>
          <RefreshCw size={13} />
          {checking ? "Checking…" : "Check again"}
        </button>
        <button type="button" className="button button-quiet" title="Remove the markers from the page" onClick={clear}>
          Clear markers
        </button>
      </div>
      {note ? (
        <p className={note.permission ? "notice notice-warning" : "notice"} role="status">
          <TriangleAlert size={14} />
          <span>{note.text}</span>
          {note.permission ? (
            <button type="button" className="button" onClick={() => void allowCapture().then(() => setNote(null))}>
              Allow screenshots
            </button>
          ) : null}
        </p>
      ) : null}
      {open ? (
        <ol className="sent-list">
          {picks.map((pick) => (
            <SentPickRow key={pick.id} pick={pick} session={session} base={base} />
          ))}
        </ol>
      ) : null}
    </section>
  );
}

function SentPickRow({ pick, session, base }: { pick: SentPick; session: SessionRef; base: string }) {
  const [reply, setReply] = useState("");
  const [sent, setSent] = useState(false);
  const [copied, setCopied] = useState(false);
  const before = fileUrl(base, session, pick.screenshot);
  const after = fileUrl(base, session, pick.checked?.screenshot);
  const what = pick.selector ?? "Region";

  const copy = () => {
    void copyText(formatPickMarkdown(pick), document).then((ok) => {
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1_500);
    });
  };

  const answer = () => {
    const text = reply.trim();
    if (!text) return;
    void api
      .sendMessage(session.agent, session.id, `About pick ${pick.number} (${what}): ${text}`, crypto.randomUUID(), {
        browserTab: typeof pick.tab_id === "number" ? pick.tab_id : undefined,
      })
      .then(() => {
        setReply("");
        setSent(true);
      });
  };

  return (
    <li className="sent-pick" data-testid="sent-pick">
      <div className="sent-pick-head">
        <span className="pick-number" aria-hidden>
          {pick.number}
        </span>
        <code className="pick-selector" title={what}>
          {what}
        </code>
        {pick.checked?.lost ? (
          <span className="lost" role="status">
            Not on the page any more
          </span>
        ) : null}
        <button
          type="button"
          className="icon-button"
          aria-label={`Copy pick ${pick.number} context`}
          title={copied ? "Copied!" : "Copy context as Markdown"}
          onClick={copy}
        >
          {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
        </button>
      </div>
      {pick.comment ? <p className="sent-comment">{pick.comment}</p> : null}
      {before || after ? (
        <div className="shots">
          {before ? (
            <figure>
              <figcaption>Sent</figcaption>
              <img src={before} alt={`Pick ${pick.number} as sent`} />
            </figure>
          ) : null}
          {after ? (
            <figure>
              <figcaption>Now</figcaption>
              <img src={after} alt={`Pick ${pick.number} now`} />
            </figure>
          ) : null}
        </div>
      ) : null}
      <div className="reply">
        <input
          aria-label={`Reply on pick ${pick.number}`}
          placeholder={sent ? "Sent. Reply again" : "Reply on this pick"}
          value={reply}
          onChange={(event) => setReply(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") answer();
          }}
        />
      </div>
    </li>
  );
}
