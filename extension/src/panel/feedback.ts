// Sending picks to the agent: the message, which says what the agent needs
// first, and the screenshot with numbered markers where the picks are.
// The rest of each pick, such as its HTML and styles, goes to the core,
// where the agent reads it with `pinrail browser picks`.

import type { Batched } from "../shared/messages";
import type { Pick, Rect } from "../shared/pick";

/** The most a message carries, the core's limit for a queued message. */
export const MESSAGE_MAX = 4000;

/** The host and path of a page, as the message names it. */
function shortUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

/** One line that says what a pick is. */
function described(pick: Pick): string {
  if (pick.kind === "region") {
    const { x, y, width, height } = pick.rect;
    const around = pick.elements.map((e) => e.selector).join(", ");
    return `Region (${Math.round(x)}, ${Math.round(y)}, ${Math.round(width)}×${Math.round(height)})${around ? `, around ${around}` : ""}`;
  }
  return pick.selector;
}

/** The second line of an element: what it is, and its component. */
function details(pick: Pick): string | null {
  if (pick.kind !== "element") return null;
  const text = pick.text ? ` "${pick.text.slice(0, 60)}${pick.text.length > 60 ? "…" : ""}"` : "";
  const tag = `<${pick.tag}${pick.classes.length ? ` class="${pick.classes.join(" ")}"` : ""}>${text}`;
  const c = pick.component;
  const where = c?.file ? ` (${c.file}${c.line ? `:${c.line}` : ""})` : "";
  const component = c && (c.names.length || c.file) ? `, ${c.names[0] ?? c.framework}${where}` : "";
  return `${tag}${component}`;
}

/**
 * The message for a batch: the person's text, the page, each pick with its
 * comment, the screenshot's path on its own line, which the app's thread
 * shows as an image, and where the agent reads the rest.
 */
export function feedbackMessage(text: string, batch: Batched[], screenshot: string | null): string {
  const first = batch[0]?.pick;
  const head = first
    ? `Feedback on ${shortUrl(first.page.url)} (${first.viewport.width}×${first.viewport.height}):`
    : "";
  const tail = [screenshot, "Details and per-element screenshots: pinrail browser picks"].filter(Boolean).join("\n");
  const parts = [text.trim(), head].filter(Boolean);
  const items = batch.map(({ number, comment, pick }) => {
    const lines = [`${number}. ${described(pick)}`];
    const more = details(pick);
    if (more) lines.push(`   ${more}`);
    if (comment.trim()) lines.push(`   ${comment.trim()}`);
    return lines.join("\n");
  });
  const compose = (shown: string[]) => [...parts, shown.join("\n"), tail].filter(Boolean).join("\n\n");
  let message = compose(items);
  // past the limit, the details go first; the agent reads them with the CLI
  if (message.length > MESSAGE_MAX) {
    message = compose(
      batch.map(
        ({ number, comment, pick }) => `${number}. ${described(pick)}${comment.trim() ? ` ${comment.trim()}` : ""}`,
      ),
    );
  }
  return message.length > MESSAGE_MAX ? `${message.slice(0, MESSAGE_MAX - 1)}…` : message;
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
