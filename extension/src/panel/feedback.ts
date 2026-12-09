// Sending picks to the agent: the message, with the picks in it as tags,
// and the screenshot with numbered markers where the picks are.
// The rest of each pick, such as its HTML and styles, goes to the core,
// where the agent reads it with `pinrail browser picks`.

import type { Batched } from "../shared/messages";
import { pickTag, splitPicks } from "@pinrail/client";
import type { Pick, Rect } from "../shared/pick";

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

/** A pick's rectangle in the screenshot's pixels, when it is in the top document. */
export function inShot(pick: Pick, scale: number): Rect | null {
  if (pick.frame) return null;
  return {
    x: (pick.rect.x - pick.scroll.x) * scale,
    y: (pick.rect.y - pick.scroll.y) * scale,
    width: pick.rect.width * scale,
    height: pick.rect.height * scale,
  };
}

async function image(dataUrl: string): Promise<ImageBitmap> {
  return createImageBitmap(await (await fetch(dataUrl)).blob());
}

const png = (canvas: OffscreenCanvas) => canvas.convertToBlob({ type: "image/png" });

/** The screenshot with each pick outlined and numbered, as the person numbered them. */
export async function annotated(dataUrl: string, batch: Batched[]): Promise<Blob> {
  const shot = await image(dataUrl);
  const canvas = new OffscreenCanvas(shot.width, shot.height);
  const g = canvas.getContext("2d")!;
  g.drawImage(shot, 0, 0);
  for (const { number, pick } of batch) {
    const scale = shot.width / pick.viewport.width;
    const r = inShot(pick, scale);
    if (!r) continue;
    // a white halo under the outline keeps it seen on any colour
    g.setLineDash([]);
    g.lineWidth = 4 * scale;
    g.strokeStyle = "#ffffff";
    g.strokeRect(r.x, r.y, r.width, r.height);
    g.lineWidth = 2 * scale;
    g.strokeStyle = "#5965cb";
    g.setLineDash(pick.kind === "region" ? [6 * scale, 4 * scale] : []);
    g.strokeRect(r.x, r.y, r.width, r.height);
    const radius = 11 * scale;
    const cx = Math.max(radius, r.x);
    const cy = Math.max(radius, r.y);
    g.setLineDash([]);
    g.fillStyle = "#ffffff";
    g.beginPath();
    g.arc(cx, cy, radius + 1.5 * scale, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#5965cb";
    g.beginPath();
    g.arc(cx, cy, radius, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#ffffff";
    g.font = `600 ${13 * scale}px system-ui, sans-serif`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillText(String(number), cx, cy + 0.5 * scale);
  }
  return png(canvas);
}

/** An element's part of the screenshot, with a small margin, or null when it is off screen. */
export async function cropped(dataUrl: string, pick: Pick): Promise<Blob | null> {
  const shot = await image(dataUrl);
  const scale = shot.width / pick.viewport.width;
  const r = inShot(pick, scale);
  if (!r) return null;
  const margin = 8 * scale;
  const x = Math.max(0, Math.floor(r.x - margin));
  const y = Math.max(0, Math.floor(r.y - margin));
  const w = Math.min(shot.width, Math.ceil(r.x + r.width + margin)) - x;
  const h = Math.min(shot.height, Math.ceil(r.y + r.height + margin)) - y;
  if (w <= 0 || h <= 0) return null;
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext("2d")!.drawImage(shot, x, y, w, h, 0, 0, w, h);
  return png(canvas);
}
