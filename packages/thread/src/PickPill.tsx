// An element the person picked in the browser, as a pill: the number the
// screenshot marks, and a short label of the element, with its selector on
// hover. A message's text shows its picks as pills, and the side panel's
// message box holds them as part of the text.

import { splitPicks, type PickRef } from "@pinrail/client";
import { Tooltip } from "@pinrail/terminal/ui/Tooltip";
import type { HTMLAttributes, ReactNode, Ref } from "react";

const label = (pick: PickRef) =>
  pick.recording ? `Recording ${pick.number}: ${pick.label}` : `Pick ${pick.number}: ${pick.label}`;
/** What the pill shows after its number: a recording says what it is. */
const shown = (pick: PickRef) => (pick.recording ? `Recording · ${pick.label}` : pick.label);

export function PickPill({ pick }: { pick: PickRef }) {
  return (
    <Tooltip label={pick.selector} side="top">
      <PickPillBody pick={pick} focusable />
    </Tooltip>
  );
}

/** The pill alone, without the tooltip: inside a link or a tooltip, it
 *  cannot take the focus either. The rest of the props, such as those a
 *  tooltip gives its anchor, go to the pill. */
export function PickPillBody({
  pick,
  focusable = false,
  ...rest
}: { pick: PickRef; focusable?: boolean; ref?: Ref<HTMLSpanElement> } & HTMLAttributes<HTMLSpanElement>) {
  return (
    <span
      {...rest}
      className={`pick-pill${pick.recording ? " is-recording" : ""}`}
      aria-label={label(pick)}
      tabIndex={focusable ? 0 : undefined}
    >
      <i aria-hidden>{pick.number}</i>
      {shown(pick)}
    </span>
  );
}

/** Text with the picks in it, which the browser extension writes as tags,
 *  shown as pills. `renderText` shows the text between them, such as with
 *  the work items it names as links, and `renderPick` a pick in place of
 *  its pill, such as one that opens the pick. */
export function PickText({
  text,
  renderText = (part) => part,
  renderPick,
}: {
  text: string;
  renderText?: (text: string, key: number) => ReactNode;
  renderPick?: (pick: PickRef, key: string) => ReactNode;
}) {
  return (
    <>
      {splitPicks(text).map((part, i) =>
        typeof part === "string" ? (
          renderText(part, i)
        ) : renderPick ? (
          renderPick(part, `${part.recording ? "r" : "p"}${part.number}-${i}`)
        ) : (
          <PickPill key={`${part.recording ? "r" : "p"}${part.number}-${i}`} pick={part} />
        ),
      )}
    </>
  );
}

/** A pill as an element, for a message box that edits its own DOM. It
 *  cannot be focused apart from the text, so its selector is its title. */
export function pickPillElement(pick: PickRef): HTMLSpanElement {
  const pill = document.createElement("span");
  pill.className = pick.recording ? "pick-pill is-recording" : "pick-pill";
  pill.contentEditable = "false";
  if (!pick.recording) pill.dataset.pill = String(pick.number);
  pill.title = pick.selector;
  const number = document.createElement("i");
  number.textContent = String(pick.number);
  number.setAttribute("aria-hidden", "true");
  pill.append(number, shown(pick));
  pill.setAttribute("aria-label", label(pick));
  return pill;
}
