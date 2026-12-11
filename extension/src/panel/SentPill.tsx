// A pick's pill in a message of the thread, once the pick was sent: a
// click opens it in the Picks tab, a dot says that its element changed
// since, and its tooltip shows the element as sent and as it is now.

import type { PickRef, SentPick } from "@pinrail/client";
import { Tooltip } from "@pinrail/terminal/ui/Tooltip";
import { PickPill } from "@pinrail/thread";
import { useContext } from "react";
import { PickShots } from "./PicksView";
import { STATUS_LABEL, SentPillContext, statusOf } from "./sentPicks";

export function SentPill({ message, text, pick }: { message?: number; text: string; pick: PickRef }) {
  const context = useContext(SentPillContext);
  const sent: SentPick | undefined = pick.recording ? undefined : context?.pickOf(message, text, pick.number);
  if (!context || !sent) return <PickPill pick={pick} />;
  const status = statusOf(sent);
  const card = (
    <span className="sent-pill-card">
      <span className="sent-pill-head">
        <span className="pick-number" aria-hidden>
          {sent.number}
        </span>
        <code>{sent.selector ?? "Region"}</code>
        <span className={`pick-status is-${status}`}>{STATUS_LABEL[status]}</span>
      </span>
      <PickShots pick={sent} session={context.session} base={context.base} />
      <span className="sent-pill-foot">Click to open in Picks</span>
    </span>
  );
  return (
    <Tooltip label={card} card side="top" align="start">
      <button
        type="button"
        className="pick-pill sent-pill"
        aria-label={`Pick ${pick.number}: ${pick.label}, ${STATUS_LABEL[status].toLowerCase()}. Open in Picks`}
        onMouseEnter={context.checkSoon}
        onFocus={context.checkSoon}
        onClick={() => context.open(sent)}
      >
        <i aria-hidden>{pick.number}</i>
        {pick.label}
        {status === "changed" ? <span className="sent-pill-changed" aria-hidden /> : null}
      </button>
    </Tooltip>
  );
}
