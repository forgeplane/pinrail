// A message's text with everything it names as pills: the elements the
// person picked in the browser, which the extension writes as tags, and the
// work items, reviews and sessions. Every place that shows a message or a
// prompt uses it, so each kind of pill shows wherever the text does.

import { PickText } from "@pinrail/thread";
import { RefText } from "../RefPill";

/** The text with its picks, work items, reviews and sessions as pills. */
export function MessageText({ text }: { text: string }) {
  return <PickText text={text} renderText={(part, key) => <RefText key={key} text={part} />} />;
}
