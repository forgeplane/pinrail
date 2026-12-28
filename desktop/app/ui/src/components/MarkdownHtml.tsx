// Markdown, or plain text with its links, rendered once for its text and the
// known key prefixes. A link to a work item, a review or a session opens it
// in the app, a link to a file on this machine shows it in its folder, any other
// link opens in the browser, and a link to an attached file goes to
// `onAttachment`.

import { useCallback, useMemo, type HTMLAttributes, type Ref } from "react";
import { renderAs, stepDiff, useItemPrefixes, type MarkdownMode } from "../lib/markdown";
import { openAgentLink, revealFile } from "../lib/native";
import { usePathsElsewhere } from "../lib/hosts";
import { useOpenItem } from "./ItemChip";
import { useOpenReview } from "./ReviewOpener";
import { useOpenSession } from "./RefPill";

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

export function MarkdownHtml({
  text,
  mode = "markdown",
  imageUrl,
  onAttachment,
  transform,
  as: Tag = "div",
  ref,
  ...props
}: Omit<HTMLAttributes<HTMLElement>, "children" | "dangerouslySetInnerHTML"> & {
  text: string;
  mode?: MarkdownMode;
  /** where an image the text shows is, for a note: null shows none */
  imageUrl?: (name: string) => string | null;
  /** a link to an attached file, by its name */
  onAttachment?: (name: string) => void;
  /** changes the rendered HTML before it is shown; defined once, outside
   *  the component that passes it */
  transform?: (html: string) => string;
  /** a span for text inside a line */
  as?: "div" | "span";
  ref?: Ref<HTMLElement>;
}) {
  const followLink = useFollowLink();
  const prefixes = useItemPrefixes();
  const html = useMemo(() => {
    const rendered = renderAs(mode, text, prefixes, imageUrl);
    return transform ? transform(rendered) : rendered;
  }, [mode, text, prefixes, imageUrl, transform]);
  return (
    <Tag
      {...props}
      ref={ref as Ref<HTMLDivElement & HTMLSpanElement>}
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
  );
}
