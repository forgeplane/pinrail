// A message rendered as Markdown, with what it names as pills, as
// MessageText shows them in plain text: the elements the person picked in
// the browser, and the work items, reviews and sessions.

import { splitPicks, type PickRef } from "@pinrail/client";
import { PickPill } from "@pinrail/thread";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useItemPrefixes } from "../../lib/markdown";
import type { Ref } from "../../lib/refText";
import { MarkdownHtml } from "../MarkdownHtml";
import { RefPill } from "../RefPill";

// a pick's place in the text while it is rendered: private use characters,
// which Markdown leaves as they are
const PICK = /\uE000(\d+)\uE001/g;
// the links the renderer makes of a key or an id
const REF_LINK = /<a href="[^"]*" class="(item|review|session)-ref" data-\w+="([^"]+)">[^<]*<\/a>/g;

/** The rendered HTML with an empty element where each pill goes. */
const withSlots = (html: string) =>
  html
    .replace(REF_LINK, (_, kind, token) => `<span data-slot="${kind}" data-token="${token}"></span>`)
    .replace(PICK, (_, index) => `<span data-slot="pick" data-token="${index}"></span>`);

/** `keepLines` starts a new line where the text does, for a message typed
 *  by a person rather than written as Markdown by an agent. */
export function MessageMarkdown({ text, keepLines = false }: { text: string; keepLines?: boolean }) {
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
        mode="note"
        text={source}
        transform={withSlots}
        className={`item-md thread-note-body message-markdown ${keepLines ? "keeps-lines" : ""}`}
      />
      {slots.map((slot, i) => {
        const { slot: kind, token } = slot.dataset;
        const pick = kind === "pick" ? picks[Number(token)] : undefined;
        if (kind === "pick" && !pick) return null;
        return createPortal(
          pick ? <PickPill pick={pick} /> : <RefPill of={{ kind, token } as Ref} />,
          slot,
          `${kind}-${token}-${i}`,
        );
      })}
    </>
  );
}
