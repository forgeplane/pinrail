// Cropping and annotating tab screenshots for picks. Kept in `shared/` so
// both the service worker (at pick time) and the side panel (at send time
// and on Check again) use the same pixel math.

import type { Pick, Rect } from "./pick";

/** A pick drawn on an annotated screenshot, in viewport CSS pixels. */
export type ShotMark = {
  number: number;
  kind: Pick["kind"];
  rect: Rect;
};

/** Whether a viewport-relative rectangle overlaps the visible viewport. */
export function inViewport(rect: Rect, viewport: { width: number; height: number }): boolean {
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.x + rect.width > 0 &&
    rect.y + rect.height > 0 &&
    rect.x < viewport.width &&
    rect.y < viewport.height
  );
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

/** Encodes a Blob as a data URL without relying on Window-only FileReader. */
export async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const chunks: string[] = [];
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + step)));
  }
  return `data:${blob.type || "image/png"};base64,${btoa(chunks.join(""))}`;
}

/** Decodes a data URL back to a Blob. */
export async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  return (await fetch(dataUrl)).blob();
}

async function image(dataUrl: string): Promise<ImageBitmap> {
  return createImageBitmap(await dataUrlToBlob(dataUrl));
}

const png = (canvas: OffscreenCanvas) => canvas.convertToBlob({ type: "image/png" });

/** Crops a viewport-relative CSS rectangle from `dataUrl`, with a small margin, or null when off screen. */
export async function croppedRect(
  dataUrl: string,
  rect: Rect,
  viewport: { width: number; height: number },
): Promise<Blob | null> {
  if (viewport.width <= 0 || viewport.height <= 0) return null;
  if (!inViewport(rect, viewport)) return null;
  const shot = await image(dataUrl);
  try {
    const scale = shot.width / viewport.width;
    const r = {
      x: rect.x * scale,
      y: rect.y * scale,
      width: rect.width * scale,
      height: rect.height * scale,
    };
    if (
      r.width <= 0 ||
      r.height <= 0 ||
      r.x + r.width <= 0 ||
      r.y + r.height <= 0 ||
      r.x >= shot.width ||
      r.y >= shot.height
    ) {
      return null;
    }
    const margin = 8 * scale;
    const x = Math.max(0, Math.floor(r.x - margin));
    const y = Math.max(0, Math.floor(r.y - margin));
    const w = Math.min(shot.width, Math.ceil(r.x + r.width + margin)) - x;
    const h = Math.min(shot.height, Math.ceil(r.y + r.height + margin)) - y;
    if (w <= 0 || h <= 0) return null;
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext("2d")!.drawImage(shot, x, y, w, h, 0, 0, w, h);
    return await png(canvas);
  } finally {
    shot.close();
  }
}

/** A pick's part of a screenshot taken at its own scroll and viewport, or null when off screen or in an iframe. */
export async function cropped(dataUrl: string, pick: Pick): Promise<Blob | null> {
  if (pick.frame) return null;
  const rect: Rect = {
    x: pick.rect.x - pick.scroll.x,
    y: pick.rect.y - pick.scroll.y,
    width: pick.rect.width,
    height: pick.rect.height,
  };
  return croppedRect(dataUrl, rect, pick.viewport);
}

/** The screenshot with each visible mark outlined and numbered at its viewport coordinates. */
export async function annotatedMarks(
  dataUrl: string,
  viewport: { width: number; height: number },
  marks: ShotMark[],
): Promise<Blob> {
  const shot = await image(dataUrl);
  try {
    const canvas = new OffscreenCanvas(shot.width, shot.height);
    const g = canvas.getContext("2d")!;
    g.drawImage(shot, 0, 0);
    if (viewport.width <= 0) return await png(canvas);
    const scale = shot.width / viewport.width;
    for (const { number, kind, rect } of marks) {
      if (!inViewport(rect, viewport)) continue;
      const r = {
        x: rect.x * scale,
        y: rect.y * scale,
        width: rect.width * scale,
        height: rect.height * scale,
      };
      // a white halo under the outline keeps it seen on any colour
      g.setLineDash([]);
      g.lineWidth = 4 * scale;
      g.strokeStyle = "#ffffff";
      g.strokeRect(r.x, r.y, r.width, r.height);
      g.lineWidth = 2 * scale;
      g.strokeStyle = "#5965cb";
      g.setLineDash(kind === "region" ? [6 * scale, 4 * scale] : []);
      g.strokeRect(r.x, r.y, r.width, r.height);
      const radius = 11 * scale;
      const cx = Math.max(radius, Math.min(shot.width - radius, r.x));
      const cy = Math.max(radius, Math.min(shot.height - radius, r.y));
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
    return await png(canvas);
  } finally {
    shot.close();
  }
}
