// Markdown, or plain text with its links, with what it names as pills. The
// app and the side panel draw the pills and follow the links each in its
// own way. A work item stays the link that the renderer makes of its key.

import { splitPicks, type PickRef } from "@pinrail/client";
import { itemPrefixesVersion, onItemPrefixes, renderAs, type MarkdownMode } from "@pinrail/markdown";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

// a pick's place in the text while it is rendered: private use characters,
// which Markdown leaves as they are
const PICK = /\uE000(\d+)\uE001/g;
// the links the renderer makes of a review's or a session's id
const REF_LINK = /<a href="[^"]*" class="(review|session)-ref" data-\w+="([^"]+)">[^<]*<\/a>/g;

/** The HTML with an empty element where each pill goes. */
const withSlots = (html: string) =>
  html
    .replace(REF_LINK, (_, kind, token) => `<span data-slot="${kind}" data-token="${token}"></span>`)
    .replace(PICK, (_, index) => `<span data-slot="pick" data-token="${index}"></span>`);

const NO_PICKS: PickRef[] = [];

/** The text with a mark in place of each pick, and the picks. */
function withoutPicks(text: string): { source: string; picks: PickRef[] } {
  const picks: PickRef[] = [];
  const source = splitPicks(text)
    .map((part) => (typeof part === "string" ? part : `\uE000${picks.push(part) - 1}\uE001`))
    .join("");
  return { source, picks };
}

/** What the text names by an id that says nothing. */
export type NamedRef = { kind: "review" | "session"; token: string };

export function MarkdownBody({
  text,
  mode = "markdown",
  imageUrl,
  renderPick,
  renderRef,
  as: Tag = "div",
  ...props
}: Omit<HTMLAttributes<HTMLElement>, "children" | "dangerouslySetInnerHTML"> & {
  text: string;
  mode?: MarkdownMode;
  /** where an image the text shows is, for a note: null shows none */
  imageUrl?: (name: string) => string | null;
  /** an element picked in the browser, which only a message names */
  renderPick: (pick: PickRef) => ReactNode;
  renderRef: (ref: NamedRef) => ReactNode;
  /** a span for text inside a line */
  as?: "div" | "span";
}) {
  const prefixes = useSyncExternalStore(onItemPrefixes, itemPrefixesVersion);
  const { source, picks } = useMemo(
    () => (mode === "message" ? withoutPicks(text) : { source: text, picks: NO_PICKS }),
    [mode, text],
  );
  const html = useMemo(() => withSlots(renderAs(mode, source, prefixes, imageUrl)), [mode, source, prefixes, imageUrl]);
  const body = useRef<HTMLDivElement & HTMLSpanElement>(null);
  const [slots, setSlots] = useState<HTMLElement[]>([]);
  // the elements are new whenever the HTML is
  useLayoutEffect(() => {
    const found = [...(body.current?.querySelectorAll<HTMLElement>("[data-slot]") ?? [])];
    setSlots((was) => (was.length || found.length ? found : was));
  }, [html]);
  return (
    <>
      {/* the renderer keeps no raw HTML, and only safe links */}
      <Tag {...props} ref={body} dangerouslySetInnerHTML={{ __html: html }} />
      {slots.map((slot, i) => {
        const { slot: kind, token } = slot.dataset;
        const pick = kind === "pick" ? picks[Number(token)] : undefined;
        if (kind === "pick" && !pick) return null;
        const pill = pick ? renderPick(pick) : renderRef({ kind, token } as NamedRef);
        return createPortal(pill, slot, `${kind}-${token}-${i}`);
      })}
    </>
  );
}
