// What the agent did with a shared tab: each command it ran, newest first,
// as a row with the agent's title, the command under it, and the result's
// size and time. A refused or failed command says why.

import { highlight } from "@pinrail/markdown";
import { Ban, Check, Copy, ExternalLink, Eye, Play, TriangleAlert } from "lucide-react";
import { useState } from "react";
import {
  activityRow,
  resultPreview,
  RESULTS,
  type ActivityRow,
  type KeptResult,
  type Results,
  type RowKind,
} from "../shared/activityRows";
import type { Activity } from "../shared/share";
import { useStored } from "../shared/stored";

/** How many entries the list shows before the person asks for all of them. */
const SHOWN = 5;

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const ICONS: Record<RowKind, typeof Eye> = { read: Eye, action: Play, refused: Ban, failed: TriangleAlert };
const KINDS: Record<RowKind, string> = { read: "Read", action: "Action", refused: "Refused", failed: "Failed" };

/** Opens a script's result in a new tab, laid out when it is whole JSON. */
function openResult(kept: KeptResult) {
  let text = kept.text;
  if (!kept.cut && !kept.threw) {
    try {
      text = JSON.stringify(JSON.parse(kept.text), null, 2);
    } catch {
      // not JSON, such as undefined: shown as it is
    }
  }
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  void chrome.tabs.create({ url });
}

/** A script opened from its row: the code, the start of its result, and what the person can do with them. */
function Script({ row, kept }: { row: ActivityRow; kept: KeptResult | undefined }) {
  const [copied, setCopied] = useState(false);
  const script = row.script ?? "";
  const html = highlight(script, "javascript");
  return (
    <div className="activity-script">
      {html ? (
        <pre aria-label="Script">
          <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
        </pre>
      ) : (
        <pre aria-label="Script">
          <code>{script}</code>
        </pre>
      )}
      {kept ? (
        <p className={`activity-result${kept.threw ? " is-threw" : ""}`} aria-label="Result">
          {kept.threw ? "Threw: " : ""}
          {resultPreview(kept)}
        </p>
      ) : row.kind === "action" ? (
        <p className="activity-result muted">The result is no longer kept.</p>
      ) : null}
      <div className="activity-script-actions">
        <button
          type="button"
          onClick={() =>
            void navigator.clipboard.writeText(script).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            })
          }
        >
          {copied ? <Check size={11} aria-hidden /> : <Copy size={11} aria-hidden />}
          {copied ? "Copied" : "Copy script"}
        </button>
        {kept ? (
          <button type="button" onClick={() => openResult(kept)} title={kept.cut ? "Opens the first 64 KB" : undefined}>
            <ExternalLink size={11} aria-hidden />
            Open the result
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function ActivityList({ entries }: { entries: Activity[] }) {
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const results = useStored<Results>(RESULTS);
  if (entries.length === 0) {
    return <p className="activity-empty muted">The agent has not read this tab yet.</p>;
  }
  const newest = [...entries].reverse();
  const shown = all ? newest : newest.slice(0, SHOWN);
  return (
    <div className="activity">
      <ol aria-label="What the agent did">
        {shown.map((entry, i) => {
          const row = activityRow(entry);
          const Icon = ICONS[row.kind];
          const opened = row.script !== null && open === entry.at;
          return (
            <li
              key={`${entry.at}-${i}`}
              className={`activity-row is-${row.kind}`}
              title={`${KINDS[row.kind]} at ${clock(entry.at)}${entry.count > 1 ? `, ${entry.count} times` : ""}`}
            >
              <span className="activity-icon" aria-label={KINDS[row.kind]}>
                <Icon size={11} aria-hidden />
              </span>
              {row.script !== null ? (
                <button
                  type="button"
                  className="activity-title"
                  aria-expanded={opened}
                  onClick={() => setOpen(opened ? null : entry.at)}
                >
                  {row.title}
                </button>
              ) : (
                <span className="activity-title">{row.title}</span>
              )}
              <span className="activity-meta">
                {entry.count > 1 ? `× ${entry.count}` : null}
                {entry.count > 1 && row.meta ? " · " : null}
                {row.meta}
              </span>
              {row.command ? <code className="activity-command">{row.command}</code> : null}
              {row.why ? <span className="activity-why">{row.why}</span> : null}
              {opened ? <Script row={row} kept={entry.result ? results?.[entry.result] : undefined} /> : null}
            </li>
          );
        })}
      </ol>
      {newest.length > SHOWN ? (
        <button type="button" className="activity-more" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${newest.length}`}
        </button>
      ) : null}
    </div>
  );
}
