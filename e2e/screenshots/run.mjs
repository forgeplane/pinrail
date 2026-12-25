// Screenshots of the app for the docs and the website, in light and dark,
// made the same way every time:
//
//   mise run screenshots                     # every scene
//   mise run screenshots -- --only inbox     # scenes whose name starts with it
//   mise run screenshots -- --no-build       # reuse the desktop binary as it is
//   mise run screenshots -- --min-change 0   # write every picture, however little it changed
//
// A clean app is started on a scratch data directory, seeded from
// fixtures/ through the API, and pinned: every time and id is rewritten to
// a fixed value, and the browser's clock is frozen at the same moment. Each
// scene then runs once per theme and saves <name>-light.png and
// <name>-dark.png where they are used: into website/public/screenshots when
// a docs page shows it as screenshot:<name>, into
// website/src/assets/screenshots when the scene marks it `site: true`, for
// the landing pages, where Astro optimizes it, and into
// desktop/app/ui/src/whats-new/<version>/ as WebP, about a third of the
// size of the PNG, when a release's What's new card uses it as its image
// and the release is still to come: a released one's pictures stay as
// they were.
// A shot that none of them uses fails the run. With --out, every shot
// goes into that folder instead.
//
// made.json records the files a full run made. The next full run that
// succeeds removes the ones it no longer makes, such as a renamed scene's;
// a file no run made, such as a shot taken by hand, is left alone.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { NOW, root, startApp } from "./app.mjs";
import { seed } from "./seed.mjs";
import { scenes } from "./scenes.mjs";
import { released } from "../../scripts/whats-new.mjs";

/**
 * What only a browser shows, or only this run knows, made to read as the
 * app does for anyone: the scratch data directory reads as the app's
 * default, and notes the shell adds outside the app are dropped or say what
 * the app would.
 */
async function scrub(page, paths) {
  const fix = ({ paths }) => {
    const clean = (text) => paths.reduce((t, [from, to]) => t.split(from).join(to), text);
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = clean(node.textContent);
      if (text !== node.textContent) node.textContent = text;
      if (node.textContent === "What macOS allows shows here in the app")
        node.textContent = "Allowed: Banners, sound on, badge";
    }
    for (const input of document.querySelectorAll("input")) input.value = clean(input.value);
    for (const note of document.querySelectorAll(".settings-note"))
      if (note.textContent === "Only in the app") note.remove();
  };
  for (const frame of page.frames()) await frame.evaluate(fix, { paths }).catch(() => {});
}

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const elsewhere = flag("--out");
/** The share of pixels, in percent, that must change for a picture to be
 *  written again: below it the file stays as it is, so that a run does not
 *  rewrite every picture for differences nobody can see. */
const minChange = Number(flag("--min-change") ?? 5);
if (!(minChange >= 0)) throw new Error("--min-change takes a percentage, such as 5");
const out = path.resolve(elsewhere ?? path.join(root, "website", "public", "screenshots"));
// shots the landing pages use go here, where Astro optimizes them
const siteAssets = path.join(root, "website", "src", "assets", "screenshots");

/** The shots the docs show, as `![…](screenshot:<name>)`. */
function docsShots(dir = path.join(root, "docs")) {
  const names = new Set();
  for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const text = fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8");
    for (const [, name] of text.matchAll(/\]\(screenshot:([a-z0-9-]+)/g)) names.add(name);
  }
  return names;
}
const inDocs = docsShots();

const appVersion = JSON.parse(fs.readFileSync(path.join(root, "desktop", "app", "package.json"), "utf8")).version;
const whatsNewDir = path.join(root, "desktop", "app", "ui", "src", "whats-new");
const releasedNotes = new Set(released(root, appVersion));

/** Maps each image that What's new shows to the folder of every release whose card uses it: the releases still to come, or with `done` the released ones. */
function whatsNewShots(dir = whatsNewDir, { done = false } = {}) {
  const where = new Map();
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const release = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    if (releasedNotes.has(release.version) !== done) continue;
    for (const card of release.cards) {
      if (card.image) where.set(card.image, [...(where.get(card.image) ?? []), path.join(dir, release.version)]);
    }
  }
  return where;
}
const inWhatsNew = whatsNewShots();
const inReleasedWhatsNew = whatsNewShots(whatsNewDir, { done: true });
const only = flag("--only");
const chosen = scenes.filter((s) => !only || only.split(",").some((start) => s.name.startsWith(start)));
if (!chosen.length) throw new Error(`no scene starts with ${only}`);

// the files a full run made, relative to the repository
const record = path.join(path.dirname(fileURLToPath(import.meta.url)), "made.json");
const made = new Set();

const app = await startApp({ build: !args.includes("--no-build") });
// WebGL in software, for the views that draw with it (the model plugin)
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });

/** Converts a PNG to WebP, encoded by the browser in a separate page. */
let encoder = null;
async function webp(png) {
  encoder ??= await (await browser.newContext()).newPage();
  const data = await encoder.evaluate(async (base64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${base64}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    canvas.getContext("2d").drawImage(img, 0, 0);
    const blob = await new Promise((done) => canvas.toBlob(done, "image/webp", 0.85));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let text = "";
    for (const b of bytes) text += String.fromCharCode(b);
    return btoa(text);
  }, png.toString("base64"));
  return Buffer.from(data, "base64");
}
/**
 * The share of pixels, in percent, that differ visibly between two images of
 * the same type, decoded by the browser. A pixel differs when one of its
 * channels moves by more than 24 of 255, which leaves out antialiasing and
 * WebP's compression noise. Images of different sizes are compared where
 * they overlap, from the top left, and every pixel of one outside the other
 * counts as changed: a view cut a few pixels shorter has barely changed.
 */
async function changed(before, after, type) {
  encoder ??= await (await browser.newContext()).newPage();
  return encoder.evaluate(
    async ({ before, after, type }) => {
      const pixels = async (base64) => {
        const img = new Image();
        img.src = `data:${type};base64,${base64}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const context = canvas.getContext("2d");
        context.drawImage(img, 0, 0);
        return context.getImageData(0, 0, img.width, img.height);
      };
      const [a, b] = await Promise.all([pixels(before), pixels(after)]);
      const width = Math.min(a.width, b.width);
      const height = Math.min(a.height, b.height);
      const total = Math.max(a.width, b.width) * Math.max(a.height, b.height);
      let differ = total - width * height;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const i = (y * a.width + x) * 4;
          const j = (y * b.width + x) * 4;
          if (
            Math.abs(a.data[i] - b.data[j]) > 24 ||
            Math.abs(a.data[i + 1] - b.data[j + 1]) > 24 ||
            Math.abs(a.data[i + 2] - b.data[j + 2]) > 24 ||
            Math.abs(a.data[i + 3] - b.data[j + 3]) > 24
          )
            differ++;
        }
      }
      return (differ / total) * 100;
    },
    { before: before.toString("base64"), after: after.toString("base64"), type },
  );
}

let failed = false;
let kept = 0;
try {
  const reviews = await seed(app);
  fs.mkdirSync(out, { recursive: true });
  fs.mkdirSync(siteAssets, { recursive: true });

  for (const theme of ["light", "dark"]) {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
      colorScheme: theme,
      locale: "en-US",
      timezoneId: "UTC",
      reducedMotion: "reduce",
    });
    for (const scene of chosen) {
      const page = await context.newPage();
      await page.clock.setFixedTime(NOW);
      // `site: true` saves the shot into the website's assets, for the
      // landing pages, which show the one for the reader's theme
      const shot = async (name, target = page, { site = false, ...options } = {}) => {
        if (!elsewhere && !inDocs.has(name) && !inWhatsNew.has(name) && !site) {
          // only a released What's new card shows it, whose picture stays
          if (inReleasedWhatsNew.has(name)) return;
          throw new Error(`${name} is shown by no docs page or What's new card, and not marked site: true`);
        }
        const folders = elsewhere
          ? [out]
          : [...(inDocs.has(name) ? [out] : []), ...(site ? [siteAssets] : []), ...(inWhatsNew.get(name) ?? [])];
        for (const folder of folders) fs.mkdirSync(folder, { recursive: true });
        if (!folders.length) return;
        await page.evaluate(() => document.fonts.ready);
        await scrub(page, [
          [app.data, "~/.local/share/pinrail"],
          [app.code, "~/code"],
        ]);
        const png = await target.screenshot({ animations: "disabled", caret: "hide", ...options });
        const whatsNew = new Set(inWhatsNew.get(name) ?? []);
        let encoded = null;
        for (const folder of folders) {
          const asWebp = !elsewhere && whatsNew.has(folder);
          const file = path.join(folder, `${name}-${theme}.${asWebp ? "webp" : "png"}`);
          if (asWebp) encoded ??= await webp(png);
          const bytes = asWebp ? encoded : png;
          made.add(path.relative(root, file));
          if (fs.existsSync(file) && minChange > 0) {
            const share = await changed(fs.readFileSync(file), bytes, asWebp ? "image/webp" : "image/png");
            if (share < minChange) {
              kept++;
              continue;
            }
            console.log(`screenshots: ${path.relative(root, file)} (${share.toFixed(1)}% changed)`);
          } else console.log(`screenshots: ${path.relative(root, file)}`);
          fs.writeFileSync(file, bytes);
        }
      };
      try {
        await scene.run({ page, app, reviews, theme, shot });
      } catch (error) {
        failed = true;
        console.error(`screenshots: ${scene.name} (${theme}) failed: ${error.stack ?? error}`);
      }
      await page.close();
    }
    await context.close();
  }
} finally {
  await browser.close();
  await app.stop();
}
if (kept) console.log(`screenshots: ${kept} kept as they were, with less than ${minChange}% of their pixels changed`);
if (failed) process.exit(1);

// a full run into the website, every scene made: what an earlier run made
// and this one did not goes, and the record is this run's
if (!only && !elsewhere) {
  const before = fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, "utf8")) : [];
  // a released What's new picture is no longer made, and stays
  const notes = path.relative(root, whatsNewDir);
  const isReleased = (file) => releasedNotes.has(path.relative(notes, path.dirname(file)));
  for (const file of before)
    if (!made.has(file) && !isReleased(file)) fs.rmSync(path.join(root, file), { force: true });
  fs.writeFileSync(record, JSON.stringify([...made].sort(), null, 2) + "\n");
}
