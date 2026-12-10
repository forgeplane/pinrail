// Sending picks to the agent: the message, with the picks in it as tags,
// and the screenshot with numbered markers where the picks are.
// The rest of each pick, such as its HTML and styles, goes to the core,
// where the agent reads it with `pinrail browser picks`.

import type { Batched, LocatedBatch, PickPageShot } from "../shared/messages";
import { pageKey } from "../shared/markers";
import { pickTag, recordingTag, splitPicks } from "@pinrail/client";
import { annotatedMarks, cropped, croppedRect, inShot, inViewport, type ShotMark } from "../shared/pickShot";

export { annotatedMarks, cropped, croppedRect, inShot, inViewport, type ShotMark };

/** The most a message carries, the core's limit for a queued message. */
export const MESSAGE_MAX = 4000;

/** The host, path, query and fragment of a page, as the message names it. */
function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}${u.search}${u.hash}`;
  } catch {
    return url;
  }
}

/**
 * The message for a batch: the person's text, with each pick in it as its
 * tag, which names the page it was picked on and its tab when the tab is
 * shared, then the screenshot's path on a line of its own, which the app's
 * thread shows as an image.
 */
export function feedbackMessage(
  text: string,
  batch: Batched[],
  screenshot: string | null,
  sharedTabs: ReadonlySet<number> = new Set(),
): string {
  const picks = new Map(batch.map(({ number, pick }) => [number, pick]));
  const tagged = splitPicks(text.trim())
    .map((part) => {
      if (typeof part === "string") return part;
      if (part.recording) return recordingTag(part);
      const pick = picks.get(part.number);
      if (!pick) return pickTag(part);
      const shared = pick.tab_id !== undefined && sharedTabs.has(pick.tab_id);
      return pickTag({ ...part, url: shortUrl(pick.page.url), tab: shared ? pick.tab_id : undefined });
    })
    .join("");
  // the person's text is cut, so that the screenshot stays
  const room = MESSAGE_MAX - (screenshot ? screenshot.length + 2 : 0);
  const said = tagged.length > room ? `${tagged.slice(0, Math.max(0, room - 1))}…` : tagged;
  return [said, screenshot].filter(Boolean).join("\n\n");
}

/** Maximum age (ms) for reusing a pick-time viewport screenshot when the active tab has not moved. */
export const REUSE_SHOT_MS = 600;

/**
 * Picks from `batch` that belong to `pageShot`'s tab/page and fall inside
 * its captured viewport, projected into `pageShot`'s viewport coordinates.
 */
export function marksForPageShot(batch: Batched[], pageShot: PickPageShot): ShotMark[] {
  const shotKey = pageKey(pageShot.url);
  const marks: ShotMark[] = [];
  for (const { number, pick } of batch) {
    if (pick.frame) continue;
    if (pageShot.tabId !== undefined && pick.tab_id !== undefined && pick.tab_id !== pageShot.tabId) continue;
    if (pageKey(pick.page.url) !== shotKey) continue;
    // Skip picks captured at a different viewport width, where reflow would invalidate document coordinates
    if (pick.viewport.width !== pageShot.viewport.width) continue;
    const rect = {
      x: pick.rect.x - pageShot.scroll.x,
      y: pick.rect.y - pageShot.scroll.y,
      width: pick.rect.width,
      height: pick.rect.height,
    };
    if (inViewport(rect, pageShot.viewport)) {
      marks.push({ number, kind: pick.kind, rect });
    }
  }
  return marks;
}

/**
 * Whether `pageShot` can be reused directly at send time instead of calling
 * `captureVisibleTab` again within the same second (avoiding Chrome's
 * 2-captures/second quota while preserving live coordinates).
 */
export function canReusePageShot(pageShot: PickPageShot, located: LocatedBatch, now = Date.now()): boolean {
  if (now - pageShot.at > REUSE_SHOT_MS || now < pageShot.at) return false;
  if (pageShot.tabId !== undefined && pageShot.tabId !== located.tabId) return false;
  if (pageKey(pageShot.url) !== pageKey(located.url)) return false;
  if (
    pageShot.viewport.width !== located.viewport.width ||
    pageShot.viewport.height !== located.viewport.height ||
    Math.abs(pageShot.scroll.x - located.scroll.x) > 1 ||
    Math.abs(pageShot.scroll.y - located.scroll.y) > 1
  ) {
    return false;
  }
  return true;
}
