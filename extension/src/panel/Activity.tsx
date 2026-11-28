// What the agent did with a shared tab: each command it ran, newest first.

import { useState } from "react";
import type { Activity } from "../shared/share";

/** How many entries the list shows before the person asks for all of them. */
const SHOWN = 5;

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

export function ActivityList({ entries }: { entries: Activity[] }) {
  const [all, setAll] = useState(false);
  if (entries.length === 0) {
    return <p className="activity-empty muted">The agent has not read this tab yet.</p>;
  }
  const newest = [...entries].reverse();
  const shown = all ? newest : newest.slice(0, SHOWN);
  return (
    <div className="activity">
      <h3>What the agent did</h3>
      <ol aria-label="What the agent did">
        {shown.map((entry, i) => (
          <li key={`${entry.at}-${i}`} className={entry.error ? "is-failed" : ""} title={entry.error}>
            <span className="activity-time muted">{clock(entry.at)}</span>
            <code className="activity-command">
              {entry.command}
              {entry.detail ? ` ${entry.detail}` : ""}
            </code>
            {entry.count > 1 ? <span className="activity-count muted">× {entry.count}</span> : null}
            {entry.error ? <span className="activity-error">failed</span> : null}
          </li>
        ))}
      </ol>
      {newest.length > SHOWN ? (
        <button type="button" className="button button-quiet" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${newest.length}`}
        </button>
      ) : null}
    </div>
  );
}
