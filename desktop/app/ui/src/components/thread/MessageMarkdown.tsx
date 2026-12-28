// A message or a prompt rendered as Markdown. The elements the person picked
// in the browser, which the extension writes as tags, and the reviews and
// sessions, whose ids say nothing, show as pills with their names. A work
// item's key stays the link that it is in an agent's replies.

import { splitPicks, type PickRef } from "@pinrail/client";
import { PickPill, PickPillBody } from "@pinrail/thread";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useItemPrefixes } from "../../lib/markdown";
import type { Ref } from "../../lib/refText";
import { MarkdownHtml } from "../MarkdownHtml";
import { RefPill, RefPillBody } from "../RefPill";

// a pick's place in the text while it is rendered: private use characters,
// which Markdown leaves as they are
const PICK = /\uE000(\d+)\uE001/g;
// the links the renderer makes of a review's or a session's id
const REF_LINK = /<a href="[^"]*" class="(review|session)-ref" data-\w+="([^"]+)">[^<]*<\/a>/g;

/** The rendered HTML with an empty element where each pill goes. */
const withSlots = (html: string) =>
  html
    .replace(REF_LINK, (_, kind, token) => `<span data-slot="${kind}" data-token="${token}"></span>`)
    .replace(PICK, (_, index) => `<span data-slot="pick" data-token="${index}"></span>`);

/** The message, with its line breaks. `inline` runs it on in one line, for a button: its links and pills
 *  cannot be clicked or focused. `inTooltip` does the same to the pills
 *  alone. */
export function MessageMarkdown({
  text,
  inline = false,
  inTooltip = false,
}: {
  text: string;
  inline?: boolean;
  inTooltip?: boolean;
}) {
  const plainPills = inline || inTooltip;
  const { source, picks } = useMemo(() => {
    const picks: PickRef[] = [];
    const source = splitPicks(text)
      .map((part) => (typeof part === "string" ? part : `\uE000${picks.push(part) - 1}\uE001`))
      .join("");
    return { source, picks };
  }, [text]);
  const prefixes = useItemPrefixes();
  const body = useRef<HTMLElement>(null);
  const [slots, setSlots] = useState<HTMLElement[]>([]);
  // the elements are new whenever the HTML is, such as when a repository's
  // keys become known
  useLayoutEffect(() => {
    const found = [...(body.current?.querySelectorAll<HTMLElement>("[data-slot]") ?? [])];
    setSlots((was) => (was.length === found.length && was.every((el, i) => el === found[i]) ? was : found));
  }, [source, prefixes]);
  return (
    <>
      <MarkdownHtml
        ref={body}
        as={inline ? "span" : "div"}
        mode="message"
        text={source}
        transform={withSlots}
        className={inline ? "message-inline" : "item-md thread-note-body message-markdown"}
      />
      {slots.map((slot, i) => {
        const { slot: kind, token } = slot.dataset;
        const pick = kind === "pick" ? picks[Number(token)] : undefined;
        if (kind === "pick" && !pick) return null;
        const ref = { kind, token } as Ref;
        const pill = plainPills ? (
          pick ? (
            <PickPillBody pick={pick} />
          ) : (
            <span className="pill ref-pill" data-ref={token}>
              <RefPillBody of={ref} />
            </span>
          )
        ) : pick ? (
          <PickPill pick={pick} />
        ) : (
          <RefPill of={ref} />
        );
        return createPortal(pill, slot, `${kind}-${token}-${i}`);
      })}
    </>
  );
}
