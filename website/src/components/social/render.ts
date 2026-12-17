import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import type { Card } from "./cards";
import Preview from "./Preview.astro";
import css from "./preview.css?inline";

// Use the same type on local and CI builds without requesting Google Fonts.
const font = createRequire(import.meta.url).resolve("@fontsource-variable/geist/files/geist-latin-wght-normal.woff2");
const face = `@font-face{font-family:Geist;font-weight:100 900;src:url(data:font/woff2;base64,${readFileSync(font, "base64")})}`;

export async function renderCard(card: Card | { title: string; screenshot: string }) {
  const container = await AstroContainer.create();
  const body = await container.renderToString(Preview, { props: { ...card } });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, reducedMotion: "reduce" });
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>${face}${css}</style>${body}`);
    await page.evaluate(async () => {
      await document.fonts.ready;
      const title = document.querySelector("h1");
      if (!title) return;
      for (let size = 84; size >= 36; size -= 2) {
        title.style.fontSize = size + "px";
        if (title.scrollWidth <= title.clientWidth && title.offsetHeight <= 254) break;
      }
    });
    return new Uint8Array(await page.screenshot());
  } finally {
    await browser.close();
  }
}
