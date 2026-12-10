// What a click in an agent's Markdown does in the side panel, which renders
// it with the app's renderer, @pinrail/markdown. A web link opens in a new
// tab, and a review's id or work item's key opens in the app. A side panel
// cannot show a file on this machine or one of a note's files, so a link to
// one does nothing.

import { stepDiff } from "@pinrail/markdown";
import { openInApp } from "./AppLink";

export function followMarkdownLink(target: HTMLElement, event: { preventDefault(): void }) {
  // a diff view's previous and next file buttons
  const step = target.closest<HTMLElement>("[data-diff-step]");
  if (step) {
    stepDiff(step);
    return;
  }
  const link = target.closest("a");
  if (!link) return;
  event.preventDefault();
  if (link.dataset.review) void openInApp(`pinrail://reviews/${link.dataset.review}`);
  else if (link.dataset.item) void openInApp(`pinrail://items/${link.dataset.item}`);
  else if (
    link.dataset.file === undefined &&
    link.dataset.attachment === undefined &&
    /^(https?|mailto):/i.test(link.href)
  )
    void chrome.tabs.create({ url: link.href });
}
