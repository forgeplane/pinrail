// Markdown, or plain text with its links, rendered once for its text and the
// known key prefixes. A link to a work item, a review or a session opens it
// in the app, a link to a file on this machine shows it in its folder, any other
// link opens in the browser, and a link to an attached file goes to
// `onAttachment`. A review and a session show as pills with their names,
// because their ids say nothing, and so do the elements picked in the
// browser that a message names. A work item shows as its key.

import { splitPicks, type PickRef } from "@pinrail/client";
import { PickPill, PickPillBody } from "@pinrail/thread";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type HTMLAttributes } from "react";
import { createPortal } from "react-dom";
import { renderAs, stepDiff, useItemPrefixes, type MarkdownMode } from "../lib/markdown";
import { openAgentLink, revealFile } from "../lib/native";
import { usePathsElsewhere } from "../lib/hosts";
import type { Ref } from "../lib/refText";
import { useOpenItem } from "./ItemChip";
import { useOpenReview } from "./ReviewOpener";
import { RefPill, RefPillBody, useOpenSession } from "./RefPill";

/** Follows a link in what an agent wrote: a work item's key, a review's id
 *  or a session's id opens it in the app, a file is shown in its folder rather than
 *  opened, since an agent can name any file, an app among them, and any
 *  other link opens in the browser. A file of a session on a server is on
 *  that server, so it is not shown. */
export function useFollowLink() {
  const elsewhere = usePathsElsewhere();
  const openItem = useOpenItem();
  const openReview = useOpenReview();
  const openSession = useOpenSession();
  return useCallback(
    (link: HTMLAnchorElement) => {
      if (link.dataset.item) openItem(link.dataset.item);
      else if (link.dataset.review) openReview(link.dataset.review);
      else if (link.dataset.session) openSession(link.dataset.session);
      else if (link.dataset.file) {
        if (!elsewhere) revealFile(link.dataset.file);
      } else openAgentLink(link.href);
    },
    [elsewhere, openItem, openReview, openSession],
  );
}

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

export function MarkdownHtml({
  text,
  mode = "markdown",
  imageUrl,
  onAttachment,
  plainPills = false,
  as: Tag = "div",
  ...props
}: Omit<HTMLAttributes<HTMLElement>, "children" | "dangerouslySetInnerHTML"> & {
  text: string;
  mode?: MarkdownMode;
  /** where an image the text shows is, for a note: null shows none */
  imageUrl?: (name: string) => string | null;
  /** a link to an attached file, by its name */
  onAttachment?: (name: string) => void;
  /** pills that cannot be clicked or focused, inside a button or a tooltip */
  plainPills?: boolean;
  /** a span for text inside a line */
  as?: "div" | "span";
}) {
  const followLink = useFollowLink();
  const prefixes = useItemPrefixes();
  // only a message names picks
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
      <Tag
        {...props}
        ref={body}
        onClick={(event: React.MouseEvent<HTMLElement>) => {
          // a diff view's previous and next file buttons
          const step = (event.target as HTMLElement).closest<HTMLElement>("[data-diff-step]");
          if (step) {
            stepDiff(step);
            return;
          }
          const link = (event.target as HTMLElement).closest("a");
          if (!link) return;
          event.preventDefault();
          const file = link.dataset.attachment;
          if (file !== undefined) onAttachment?.(file);
          else followLink(link);
        }}
        // the renderer keeps no raw HTML, and only safe links
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {slots.map((slot, i) => {
        const { slot: kind, token } = slot.dataset;
        const key = `${kind}-${token}-${i}`;
        if (kind === "pick") {
          const pick = picks[Number(token)];
          if (!pick) return null;
          return createPortal(plainPills ? <PickPillBody pick={pick} /> : <PickPill pick={pick} />, slot, key);
        }
        const ref = { kind, token } as Ref;
        return createPortal(
          plainPills ? (
            <span className="pill ref-pill" data-ref={token}>
              <RefPillBody of={ref} />
            </span>
          ) : (
            <RefPill of={ref} />
          ),
          slot,
          key,
        );
      })}
    </>
  );
}
