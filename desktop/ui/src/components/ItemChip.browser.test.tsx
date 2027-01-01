// A work item's chip with the app's styles and fonts, as the window shows it.
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import solarized from "../../../../crates/core/themes/solarized-light.json";
import { cleanup, render } from "../testing/render";
import { ItemChip } from "./ItemChip";

afterEach(cleanup);

/** Where the text of `el` sits: the bottom of an empty inline block put at
 *  its end, which lies on the text's baseline. */
function baseline(el: Element) {
  const mark = document.createElement("span");
  mark.style.display = "inline-block";
  el.append(mark);
  const y = mark.getBoundingClientRect().bottom;
  mark.remove();
  return y;
}

test("the chip's key and title share a baseline", async () => {
  await import("@fontsource-variable/inter/wght.css");
  await import("../theme.css");
  await render(<ItemChip item={{ key: "PIN-701", title: "Marketing shorts character" }} />, { bare: true });
  await document.fonts.ready;
  const key = document.querySelector(".item-chip .mono")!;
  const title = document.querySelector(".item-chip-title")!;
  expect(baseline(key)).toBeCloseTo(baseline(title), 1);
});

/** The colour drawn inside the left end of `el`, as red, green and blue. */
async function drawnColour(el: Element) {
  const base64 = await page.elementLocator(el).screenshot({ save: false });
  const img = new Image();
  img.src = `data:image/png;base64,${base64}`;
  await img.decode();
  const context = new OffscreenCanvas(img.width, img.height).getContext("2d")!;
  context.drawImage(img, 0, 0);
  const scale = img.height / el.getBoundingClientRect().height;
  return [...context.getImageData(Math.round(4 * scale), Math.round(img.height / 2), 1, 1).data].slice(0, 3);
}

test("the chip takes more of the accent under the pointer in a light theme", async () => {
  await import("../theme.css");
  const root = document.documentElement;
  root.dataset.theme = "light";
  root.style.setProperty("--accent", solarized.colors.accent);
  root.style.setProperty("--accent-bg", solarized.colors["accent-bg"]);
  try {
    await render(<ItemChip item={{ key: "PIN-701", title: "Marketing shorts character" }} />, { bare: true });
    const chip = document.querySelector(".item-chip")!;
    // the test before can leave the pointer where the chip now is
    await userEvent.unhover(chip);
    const [red] = await drawnColour(chip);
    await userEvent.hover(chip);
    const [hovered] = await drawnColour(chip);
    expect(hovered).toBeLessThan(red);
  } finally {
    root.style.removeProperty("--accent");
    root.style.removeProperty("--accent-bg");
    delete root.dataset.theme;
  }
});
