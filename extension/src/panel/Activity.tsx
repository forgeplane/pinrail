// What the agent did with a shared tab: each command it ran, newest first,
// as a row with the agent's title, the command under it, and the result's
// size and time. A refused or failed command says why.

import { Ban, Eye, Play, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { activityRow, type RowKind } from "../shared/activityRows";
import type { Activity } from "../shared/share";

/** How many entries the list shows before the person asks for all of them. */
const SHOWN = 5;

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const ICONS: Record<RowKind, typeof Eye> = { read: Eye, action: Play, refused: Ban, failed: TriangleAlert };
const KINDS: Record<RowKind, string> = { read: "Read", action: "Action", refused: "Refused", failed: "Failed" };

export function ActivityList({ entries }: { entries: Activity[] }) {
  const [all, setAll] = useState(false);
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
          return (
            <li
              key={`${entry.at}-${i}`}
              className={`activity-row is-${row.kind}`}
              title={`${KINDS[row.kind]} at ${clock(entry.at)}${entry.count > 1 ? `, ${entry.count} times` : ""}`}
            >
              <span className="activity-icon" aria-label={KINDS[row.kind]}>
                <Icon size={11} aria-hidden />
              </span>
              <span className="activity-title">{row.title}</span>
              <span className="activity-meta">
                {entry.count > 1 ? `× ${entry.count}` : null}
                {entry.count > 1 && row.meta ? " · " : null}
                {row.meta}
              </span>
              {row.command ? <code className="activity-command">{row.command}</code> : null}
              {row.why ? <span className="activity-why">{row.why}</span> : null}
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
