// libghostty-vt's screen drawn on a canvas, checked by its pixels.
import { expect, test } from "vitest";
import { GhosttyCore } from "./core";
import { CanvasRenderer } from "./renderer";
import { GhosttyRuntime } from "./runtime";

const background = { r: 0, g: 0, b: 0 };
const theme = { foreground: { r: 255, g: 255, b: 255 }, background, cursor: { r: 255, g: 255, b: 255 } };
const font = { family: "Menlo, monospace", size: 16, lineHeight: 1.25 };

async function draw(output: string) {
  // before the canvas, as in the app: a frame drawn during this wait would
  // measure the canvas, and WebKit can then report a ResizeObserver loop
  // when the first draw resizes it
  const runtime = await GhosttyRuntime.instantiate();
  const host = document.createElement("div");
  host.style.position = "relative";
  document.body.append(host);
  const renderer = new CanvasRenderer(host, font, { r: 60, g: 60, b: 120 });
  const { width, height } = renderer.cell;
  const core = GhosttyCore.create(runtime, 20, 4, width, height, theme, () => {});
  core.write(new TextEncoder().encode(output));
  const snapshot = core.snapshot();
  renderer.draw(snapshot, true);
  const ctx = renderer.canvas.getContext("2d")!;
  const ratio = renderer.canvas.width / (20 * width);
  /** The pixels of cells `[col, col + span)` on `row`, as [r, g, b] each. */
  const pixels = (col: number, row: number, span = 1) => {
    const data = ctx.getImageData(
      Math.round(col * width * ratio),
      Math.round(row * height * ratio),
      Math.round(span * width * ratio),
      Math.round(height * ratio),
    );
    const out: { x: number; y: number; rgb: number[] }[] = [];
    for (let i = 0; i < data.data.length; i += 4) {
      const n = i / 4;
      out.push({ x: n % data.width, y: Math.floor(n / data.width), rgb: [...data.data.slice(i, i + 3)] });
    }
    return { all: out, width: data.width, height: data.height };
  };
  return { core, snapshot, pixels, dispose: () => (core.dispose(), renderer.dispose(), host.remove()) };
}

const lit = ({ rgb }: { rgb: number[] }) => rgb.some((c) => c > 60);

test("the same find matches set again leave nothing to draw", async () => {
  const runtime = await GhosttyRuntime.instantiate();
  const host = document.createElement("div");
  host.style.position = "relative";
  document.body.append(host);
  const renderer = new CanvasRenderer(host, font, { r: 60, g: 60, b: 120 });
  const { width, height } = renderer.cell;
  const core = GhosttyCore.create(runtime, 20, 4, width, height, theme, () => {});
  core.write(new TextEncoder().encode("one match\r\nand another match"));
  let snapshot = core.snapshot();
  const spans = () => [
    { row: 0, start: 4, end: 9 },
    { row: 1, start: 12, end: 17 },
  ];
  renderer.setMatches(spans());
  renderer.draw(snapshot, true);
  snapshot = core.snapshot();
  renderer.setMatches(spans());
  expect(renderer.changes(snapshot, true)).toBe(false);
  renderer.setMatches([{ row: 0, start: 4, end: 9 }]);
  expect(renderer.changes(snapshot, true)).toBe(true);
  core.dispose();
  renderer.dispose();
  host.remove();
});

test("text is drawn in its colour in its own cell", async () => {
  const { pixels, dispose } = await draw("\x1b[31mX\x1b[0m");
  // red, though its edges blend into the black
  const red = pixels(0, 0).all.filter(({ rgb: [r, g, b] }) => r > 90 && r > g + 60 && r > b + 60);
  expect(red.length).toBeGreaterThan(5);
  expect(pixels(1, 0).all.filter(lit)).toHaveLength(0);
  dispose();
});

test("a box line runs unbroken across its cells", async () => {
  const { pixels, dispose } = await draw("──");
  const { all, width, height } = pixels(0, 0, 2);
  // some scanline is lit from the first pixel of the two cells to the last
  const rows = new Map<number, number>();
  for (const p of all) if (lit(p)) rows.set(p.y, (rows.get(p.y) ?? 0) + 1);
  expect([...rows.values()].some((n) => n === width)).toBe(true);
  // and it is the middle of the cell
  const middle = [...rows.entries()].find(([, n]) => n === width)![0];
  expect(Math.abs(middle - height / 2)).toBeLessThanOrEqual(2);
  dispose();
});

test("a wide emoji covers both its cells, drawn whole", async () => {
  const { snapshot, pixels, dispose } = await draw("👍z");
  expect(snapshot.rowData[0].cells[0].text).toBe("👍");
  expect(pixels(0, 0).all.filter(lit).length).toBeGreaterThan(5);
  expect(pixels(1, 0).all.filter(lit).length).toBeGreaterThan(5);
  dispose();
});

test("a symbol shown as text is drawn in each cell's own colour", async () => {
  // ⚠ with VS15, its text presentation, in red, then in green
  const t = await draw("\x1b[38;2;255;0;0m\u26a0\ufe0e \x1b[38;2;0;255;0m\u26a0\ufe0e\x1b[0m");
  const tint = (col: number) => {
    const shown = t.pixels(col, 0).all.filter(lit);
    return {
      red: shown.filter(({ rgb: [r, g] }) => r > g + 60).length,
      green: shown.filter(({ rgb: [r, g] }) => g > r + 60).length,
    };
  };
  const [first, second] = [tint(0), tint(2)];
  t.dispose();
  expect(first.red).toBeGreaterThan(0);
  expect(first.green).toBe(0);
  expect(second.green).toBeGreaterThan(0);
  expect(second.red).toBe(0);
});

test("a curly underline is drawn in its own colour", async () => {
  const { snapshot, pixels, dispose } = await draw("\x1b[4:3m\x1b[58:2::0:255:0mu\x1b[0m");
  const cell = snapshot.rowData[0].cells[0];
  expect(cell.underline).toBe(3);
  expect(cell.underlineColor).toEqual({ r: 0, g: 255, b: 0 });
  const green = pixels(0, 0).all.filter(({ rgb: [r, g, b] }) => g > 150 && r < 100 && b < 100);
  expect(green.length).toBeGreaterThan(3);
  dispose();
});

test("letters and spaces of one style are drawn as one string, each in its cell", async () => {
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  const drawn: string[] = [];
  CanvasRenderingContext2D.prototype.fillText = function (this: CanvasRenderingContext2D, text, x, y, maxWidth) {
    drawn.push(text);
    return maxWidth === undefined ? fillText.call(this, text, x, y) : fillText.call(this, text, x, y, maxWidth);
  };
  try {
    const word = await draw("hello world 42->x");
    // the punctuation, which a font may join into a ligature, alone
    expect(drawn).toEqual(["hello world 42", "-", ">", "x"]);
    // a letter lands where it does when drawn alone in its cell
    const alone = await draw("          d");
    expect(word.pixels(10, 0).all).toEqual(alone.pixels(10, 0).all);
    word.dispose();
    alone.dispose();
  } finally {
    CanvasRenderingContext2D.prototype.fillText = fillText;
  }
});

test("backgrounds meet without seams at a fractional pixel ratio", async () => {
  const real = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, get: () => 1.5 });
  const runtime = await GhosttyRuntime.instantiate();
  const host = document.createElement("div");
  host.style.position = "relative";
  document.body.append(host);
  // cells and rows that end between device pixels: 9.6 by 21 CSS pixels
  const renderer = new CanvasRenderer(host, { family: "Menlo, monospace", size: 16, lineHeight: 1.3 }, background);
  const { width, height } = renderer.cell;
  const core = GhosttyCore.create(runtime, 12, 3, width, height, theme, () => {});
  try {
    // red then blue on two rows: no pixel between them shows the black under them
    const two = "\x1b[41m   \x1b[44m   \x1b[0m";
    core.write(new TextEncoder().encode(`${two}\r\n${two}`));
    renderer.draw(core.snapshot(), true);
    const ratio = 1.5;
    const data = renderer.canvas
      .getContext("2d")!
      .getImageData(0, 0, Math.floor(6 * width * ratio), Math.floor(2 * height * ratio)).data;
    const seams = [];
    for (let i = 0; i < data.length; i += 4) if (data[i]! + data[i + 2]! < 230) seams.push(i / 4);
    expect(seams).toEqual([]);
  } finally {
    core.dispose();
    renderer.dispose();
    host.remove();
    if (real) Object.defineProperty(window, "devicePixelRatio", real);
    else delete (window as { devicePixelRatio?: number }).devicePixelRatio;
  }
});
