// Markdown, or plain text with its links, rendered once for its text and the
// known key prefixes. A link to a work item, a review or a session opens it
// in the app, a link to a file on this machine shows it in its folder, any other
// link opens in the browser, and a link to an attached file goes to
// `onAttachment`. A review and a session show as pills with their names,
// because their ids say nothing, and so do the elements picked in the
// browser that a message names. A work item shows as its key.

import { MarkdownBody, PickPill, PickPillBody } from "@pinrail/thread";
import { useCallback, type ComponentProps } from "react";
import { stepDiff } from "../lib/markdown";
import { openAgentLink, revealFile } from "../lib/native";
import { usePathsElsewhere } from "../lib/hosts";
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

export function MarkdownHtml({
  onAttachment,
  plainPills = false,
  ...props
}: Omit<ComponentProps<typeof MarkdownBody>, "renderPick" | "renderRef" | "onClick"> & {
  /** a link to an attached file, by its name */
  onAttachment?: (name: string) => void;
  /** pills that cannot be clicked or focused, inside a button or a tooltip */
  plainPills?: boolean;
}) {
  const followLink = useFollowLink();
  return (
    <MarkdownBody
      {...props}
      onClick={(event) => {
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
      renderPick={(pick) => (plainPills ? <PickPillBody pick={pick} /> : <PickPill pick={pick} />)}
      renderRef={(ref) =>
        plainPills ? (
          <span className="pill ref-pill" data-ref={ref.token}>
            <RefPillBody of={ref} />
          </span>
        ) : (
          <RefPill of={ref} />
        )
      }
    />
  );
}
