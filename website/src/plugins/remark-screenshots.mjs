// A screenshot of the app in the docs, in the reader's theme. Written as
// `![alt](screenshot:inbox "caption")`, it becomes a figure with both
// /screenshots/inbox-light.png and -dark.png, which `mise run screenshots`
// makes, and the stylesheet shows the one for the current theme. When only a
// single /screenshots/<name>.png exists (for example, a full browser window),
// it shows that picture in both themes. A click opens it at full size
// (public/docs.js). Screenshots written one after another in one paragraph
// become one figure that shows one at a time, each with its own caption, with
// a dot for each; zoomed, arrows move between them.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { visit } from "unist-util-visit";

const SHOTS_DIR = fileURLToPath(new URL("../../public/screenshots", import.meta.url));
const escape = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function pngSize(file) {
  try {
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(24);
    fs.readSync(fd, buf, 0, 24, 0);
    fs.closeSync(fd);
    if (buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
      return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
    }
  } catch {
    /* missing or non-PNG: fall back to the app window's size */
  }
  return { width: 1440, height: 900 };
}

function shotMeta(name) {
  const light = path.join(SHOTS_DIR, `${name}-light.png`);
  const single = path.join(SHOTS_DIR, `${name}.png`);
  if (!fs.existsSync(light) && fs.existsSync(single)) {
    const { width, height } = pngSize(single);
    return { paired: false, width, height, narrow: height > width };
  }
  const { width, height } = pngSize(light);
  return { paired: true, width, height, narrow: height > width };
}

const shotImages = (name, alt, meta) => {
  if (!meta.paired) {
    return `<img src="/screenshots/${name}.png" alt="${alt}" width="${meta.width}" height="${meta.height}" loading="lazy" decoding="async" />`;
  }
  return ["light", "dark"]
    .map(
      (theme) =>
        `<img class="pr-shot-${theme}" src="/screenshots/${name}-${theme}.png" alt="${theme === "light" ? alt : ""}" width="${meta.width}" height="${meta.height}" loading="lazy" decoding="async" />`,
    )
    .join("");
};

// the picture is a button: the app is shown whole, so it opens full size to be read
const shotButton = (name, alt, meta) =>
  `<button type="button" class="pr-shot-open" aria-label="Enlarge: ${alt}">${shotImages(name, alt, meta)}<span class="pr-shot-hint" aria-hidden="true">Click to enlarge</span></button>`;

const isShot = (child) => child.type === "image" && child.url.startsWith("screenshot:");

export default function remarkScreenshots() {
  return (tree) => {
    visit(tree, "paragraph", (node, index, parent) => {
      if (!parent) return;
      const shots = node.children.filter(isShot);
      const rest = node.children.filter((c) => !isShot(c) && !(c.type === "text" && !c.value.trim()));
      if (!shots.length || rest.length) return;
      if (shots.length === 1) {
        const [image] = shots;
        const name = image.url.slice("screenshot:".length);
        const meta = shotMeta(name);
        const alt = escape(image.alt ?? "");
        const cls = meta.narrow ? "pr-shot pr-shot--narrow" : "pr-shot";
        parent.children[index] = {
          type: "html",
          value: `<figure class="${cls}">${shotButton(name, alt, meta)}${image.title ? `<figcaption>${escape(image.title)}</figcaption>` : ""}</figure>`,
        };
        return;
      }
      // several in one paragraph: one figure showing one at a time, each with
      // its own caption, and a dot for each to move between them
      const metas = shots.map((image) => shotMeta(image.url.slice("screenshot:".length)));
      const allNarrow = metas.every((m) => m.narrow);
      const slides = shots
        .map((image, i) => {
          const name = image.url.slice("screenshot:".length);
          return `<div class="pr-slide" data-slide="${i}" ${i === 0 ? "" : "hidden"}>${shotButton(name, escape(image.alt ?? ""), metas[i])}${image.title ? `<figcaption>${escape(image.title)}</figcaption>` : ""}</div>`;
        })
        .join("");
      const dots = shots
        .map(
          (image, i) =>
            `<button type="button" class="pr-dot" data-dot="${i}" aria-label="${escape(`Picture ${i + 1} of ${shots.length}${image.title ? `: ${image.title}` : ""}`)}" aria-current="${i === 0}"></button>`,
        )
        .join("");
      const cls = allNarrow ? "pr-shot pr-shots pr-shot--narrow" : "pr-shot pr-shots";
      parent.children[index] = {
        type: "html",
        value: `<figure class="${cls}">${slides}<div class="pr-dots not-content" role="group" aria-label="Pictures">${dots}</div></figure>`,
      };
    });
  };
}
