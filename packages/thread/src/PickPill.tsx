// An element the person picked in the browser, as a pill: the number the
// screenshot marks, and a short label of the element, with its selector on
// hover. A message's text shows its picks as pills, and the side panel's
// message box holds them as part of the text.

import { splitPicks, type PickRef } from "@pinrail/client";
import { Tooltip } from "@pinrail/terminal/ui/Tooltip";
import type { ReactNode } from "react";

const label = (pick: PickRef) => `Pick ${pick.number}: ${pick.label}`;

export function PickPill({ pick }: { pick: PickRef }) {
  return (
    <Tooltip label={pick.selector} side="top">
      <span className="pick-pill" aria-label={label(pick)} tabIndex={0}>
        <i aria-hidden>{pick.number}</i>
        {pick.label}
      </span>
    </Tooltip>
  );
}

/** Text with the picks in it, which the browser extension writes as tags,
 *  shown as pills. `renderText` shows the text between them, such as with
 *  the work items it names as links. */
export function PickText({
  text,
  renderText = (part) => part,
}: {
  text: string;
  renderText?: (text: string, key: number) => ReactNode;
}) {
  return (
    <>
      {splitPicks(text).map((part, i) =>
        typeof part === "string" ? renderText(part, i) : <PickPill key={`${part.number}-${i}`} pick={part} />,
      )}
    </>
  );
}

/** A pill as an element, for a message box that edits its own DOM. It
 *  cannot be focused apart from the text, so its selector is its title. */
export function pickPillElement(pick: PickRef): HTMLSpanElement {
  const pill = document.createElement("span");
  pill.className = "pick-pill";
  pill.contentEditable = "false";
  pill.dataset.pill = String(pick.number);
  pill.title = pick.selector;
  const number = document.createElement("i");
  number.textContent = String(pick.number);
  number.setAttribute("aria-hidden", "true");
  pill.append(number, pick.label);
  pill.setAttribute("aria-label", label(pick));
  return pill;
}
