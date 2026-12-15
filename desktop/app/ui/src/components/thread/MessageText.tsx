// A message's text with everything it names as pills: the elements the
// person picked in the browser, which the extension writes as tags, and the
// work items, reviews and sessions. Every place that shows a message or a
// prompt uses it, so each kind of pill shows wherever the text does.

import { PickPillBody, PickText } from "@pinrail/thread";
import { RefText } from "../RefPill";

/** The text with its picks, work items, reviews and sessions as pills.
 *  Inside a link or a tooltip, `inLink` shows the pills without links,
 *  tooltips or focus of their own. */
export function MessageText({ text, inLink = false }: { text: string; inLink?: boolean }) {
  return (
    <PickText
      text={text}
      renderText={(part, key) => <RefText key={key} text={part} inLink={inLink} />}
      renderPick={inLink ? (pick, key) => <PickPillBody key={key} pick={pick} /> : undefined}
    />
  );
}
