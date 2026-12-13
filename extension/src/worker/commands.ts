// The commands that the Pinrail app sends for an agent: reading the page's
// elements, styles and accessibility tree, taking a screenshot, reloading,
// and fetching the body of a request. Each goes to the shared tab through
// the browser's debugger protocol.

import { debuggerSource } from "./debuggerSource";
import { axOutline, outline, type AxNode, type DomNode } from "../shared/outline";
import {
  buildStyles,
  extractStyles,
  sheetOwnerFromNode,
  type MatchedStyles,
  type SheetHeader,
  type SheetOwner,
} from "../shared/styles";
import type { Params, Send, Target } from "./debuggee";
import { CommandError, type Command, type CommandResult } from "./link";
import {
  click,
  hover,
  dragElement,
  handleDialog,
  pressKey,
  selectOption,
  typeText,
  uploadFiles,
  type DialogContext,
} from "./actions";
import { fit, MAX_SHOWN, saved } from "./fit";
import { lookupInPage } from "./source";

/** The most characters of a body in one answer. */
const MAX_BODY = 256 * 1024;
/** The most bytes of a screenshot, past which it is scaled down. */
const MAX_SCREENSHOT = 4 * 1024 * 1024;
/** How long a reload waits for the page to load, in milliseconds. */
const LOAD_WITHIN = 25_000;
/** How long after the load the page's errors may still arrive. */
const SETTLE = 300;

/** The element a selector names, as the protocol's id of it. Shadow roots are joined with ` >>> `. */
export async function element(send: Send, selector: string): Promise<{ objectId: string; matches: number }> {
  const parts = selector.split(">>>").map((part) => part.trim());
  const find = `(function (parts) {
    let root = document, found = null, matches = 0;
    for (const part of parts) {
      matches = root.querySelectorAll(part).length;
      found = root.querySelector(part);
      if (!found) return null;
      root = found.shadowRoot || found;
    }
    return { found, matches };
  })(${JSON.stringify(parts)})`;
  const evaluated = await send("Runtime.evaluate", { expression: find, objectGroup: "pinrail" });
  if (evaluated.exceptionDetails) {
    throw new CommandError("invalid", `${JSON.stringify(selector)} is not a valid selector.`);
  }
  if (evaluated.result?.subtype === "null" || !evaluated.result?.objectId) {
    throw new CommandError("not_found", `No element matches ${selector}.`);
  }
  const holder = evaluated.result.objectId as string;
  const read = (name: string) =>
    send("Runtime.callFunctionOn", {
      objectId: holder,
      functionDeclaration: `function () { return this.${name}; }`,
      objectGroup: "pinrail",
    });
  const [found, matches] = await Promise.all([read("found"), read("matches")]);
  return { objectId: found.result.objectId, matches: matches.result.value };
}

async function dom({ send }: Target, params: Params): Promise<CommandResult> {
  const selector: string = params.selector || "body";
  const { objectId, matches } = await element(send, selector);
  const about = { selector, matches };
  if (params.html) {
    const { outerHTML } = await send("DOM.getOuterHTML", { objectId });
    const html = String(outerHTML);
    const kept = fit(html, Boolean(params.full));
    return { result: { ...about, html: kept, cut: kept.length < html.length, length: html.length } };
  }
  if (params.a11y) {
    const { node } = await send("DOM.describeNode", { objectId });
    await send("Accessibility.enable");
    try {
      const { nodes } = await send("Accessibility.getFullAXTree");
      const whole = !params.selector;
      return { result: { ...about, a11y: axOutline(nodes as AxNode[], whole ? undefined : node.backendNodeId) } };
    } finally {
      await send("Accessibility.disable").catch(() => {});
    }
  }
  const depth = Math.max(1, Math.min(Number(params.depth) || 4, 20));
  const { node } = await send("DOM.describeNode", { objectId, depth, pierce: true });
  return { result: { ...about, depth, ...outline(node as DomNode) } };
}

async function styles({ send, collect }: Target, params: Params): Promise<CommandResult> {
  const selector = String(params.selector ?? "");
  if (!selector) throw new CommandError("invalid", "Name the element with a selector.");
  const { objectId, matches } = await element(send, selector);
  await send("DOM.getDocument", { depth: 0 });
  const { nodeId } = await send("DOM.requestNode", { objectId });
  // turning the styles on again names every style sheet of the page
  await send("CSS.disable").catch(() => {});
  const added = await collect("CSS.styleSheetAdded", () => send("CSS.enable"));
  const sheets = new Map(added.map((event) => [event.header.styleSheetId as string, event.header as SheetHeader]));
  const [{ computedStyle }, matched] = await Promise.all([
    send("CSS.getComputedStyleForNode", { nodeId }),
    send("CSS.getMatchedStylesForNode", { nodeId }),
  ]);
  const wanted: string[] | undefined = Array.isArray(params.properties) ? params.properties : undefined;
  const extracted = extractStyles(matched as MatchedStyles, sheets, wanted);
  const owners = new Map<string, SheetOwner>();
  await Promise.all(
    extracted.sheetIds.map(async (id) => {
      const ownerNode = sheets.get(id)?.ownerNode;
      if (typeof ownerNode !== "number") return;
      const described = await send("DOM.describeNode", { backendNodeId: ownerNode }).catch(() => null);
      const owner = sheetOwnerFromNode(described?.node);
      if (owner) owners.set(id, owner);
    }),
  );
  const analyzed = buildStyles(extracted, computedStyle as { name: string; value: string }[], sheets, owners, wanted);
  return { result: { selector, matches, ...analyzed } };
}

function decode(base64: string): Uint8Array {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** How long a page has to lay itself out again at another width or in
 *  another color scheme, at most: a tab in the background draws no frames. */
const RELAYOUT_WITHIN = 300;

/** A screenshot, at another screen width or in another color scheme when
 *  `width` or `scheme` asks for one. The tab shows the page that way while
 *  the screenshot is taken, and goes back as it was after. */
async function screenshot(target: Target, params: Params): Promise<CommandResult> {
  const width = params.width === undefined || params.width === null ? null : Number(params.width);
  const scheme = params.scheme === "light" || params.scheme === "dark" ? params.scheme : null;
  if (width === null && scheme === null) return capture(target, params);
  const { send } = target;
  try {
    if (width !== null) {
      // the window's height and pixel ratio stay as they are
      await send("Emulation.setDeviceMetricsOverride", { width, height: 0, deviceScaleFactor: 0, mobile: false });
    }
    if (scheme !== null) {
      await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
    }
    await relayout(send);
    const taken = await capture(target, params);
    taken.result = { ...(taken.result as object), screen_width: width, scheme };
    return taken;
  } finally {
    if (width !== null) await send("Emulation.clearDeviceMetricsOverride").catch(() => {});
    if (scheme !== null) await send("Emulation.setEmulatedMedia", { features: [] }).catch(() => {});
  }
}

/**
 * Brings an element into view for its picture: centred when it fits on the
 * screen, or with its top at the top of the screen when it is taller. Then
 * waits a while for its images to load and decode, the lazy ones
 * too, and answers how many are still loading.
 */
const FRAME_ELEMENT = `async function (within, margin) {
  const fits = this.getBoundingClientRect().height <= innerHeight - margin;
  this.scrollIntoView({ block: fits ? "center" : "start", inline: "nearest", behavior: "instant" });
  const images = [this, ...this.querySelectorAll("img")].filter((e) => e instanceof HTMLImageElement);
  for (const image of images) if (image.loading === "lazy" && !image.complete) image.loading = "eager";
  const loaded = (image) =>
    (image.complete ? Promise.resolve() : new Promise((done) => {
      image.addEventListener("load", done, { once: true });
      image.addEventListener("error", done, { once: true });
    })).then(() => image.decode().catch(() => {}));
  await Promise.race([Promise.all(images.map(loaded)), new Promise((done) => setTimeout(done, within))]);
  await new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); setTimeout(done, 100); });
  return images.filter((image) => !image.complete).length;
}`;

/** How long a screenshot waits for the images of its element, in milliseconds. */
const IMAGES_WITHIN = 3_000;

/** The page's scroll position, as a script that scrolls back to it. */
async function scrolledBack(send: Send): Promise<string> {
  const scroll = await send("Runtime.evaluate", { expression: "[scrollX, scrollY]", returnByValue: true });
  const [x, y] = (scroll.result?.value as number[] | undefined) ?? [0, 0];
  return `scrollTo({ left: ${x}, top: ${y}, behavior: "instant" })`;
}

/** Takes a screenshot of the screen, the page or an element. An element is
 *  left in view, as the person's Follow agent shows it. */
async function capture({ send }: Target, params: Params): Promise<CommandResult> {
  const back = params.full_page ? await scrolledBack(send) : "";
  try {
    return await captureArea(send, params);
  } finally {
    await send("Runtime.evaluate", { expression: `(${SHOW_FIXED})(); ${back}` }).catch(() => {});
  }
}

/** Hides the fixed and sticky elements outside the one pictured, such as a
 *  page's header, which would cover it, or show again in each slice of a
 *  tall picture. */
const HIDE_FIXED = `function () {
  const pictured = this instanceof Element ? this : null;
  for (const element of document.querySelectorAll("body *")) {
    if (element.hasAttribute("data-pinrail-hidden")) continue;
    if (pictured && (pictured.contains(element) || element.contains(pictured))) continue;
    const { position } = getComputedStyle(element);
    if (position !== "fixed" && position !== "sticky") continue;
    element.setAttribute("data-pinrail-hidden", element.style.getPropertyValue("visibility"));
    element.style.setProperty("visibility", "hidden", "important");
  }
}`;

const SHOW_FIXED = `function () {
  for (const element of document.querySelectorAll("[data-pinrail-hidden]")) {
    element.style.setProperty("visibility", element.getAttribute("data-pinrail-hidden"));
    element.removeAttribute("data-pinrail-hidden");
  }
}`;

type Clip = { x: number; y: number; width: number; height: number };

/**
 * How much of the screen's bottom a picture leaves out, in CSS pixels. When
 * Chrome's debugging bar opens above the page, the browser paints less than
 * the page is told for a moment, and repeats the top below that.
 */
const MARGIN = 100;
/** How many slices of a tall picture are taken again, at most, because the screen changed. */
const MAX_RETAKES = 5;
/** The tallest picture, in CSS pixels; a taller element is cut at its bottom. */
const MAX_HEIGHT = 16_000;
/** The most pixels a picture joined from slices has before it is scaled down. */
const MAX_PIXELS = 40_000_000;

async function captureArea(send: Send, params: Params): Promise<CommandResult> {
  let loading = 0;
  let objectId: string | null = null;
  if (params.selector) {
    objectId = (await element(send, String(params.selector))).objectId;
    const framed = await send("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: FRAME_ELEMENT,
      arguments: [{ value: IMAGES_WITHIN }, { value: MARGIN }],
      awaitPromise: true,
      returnByValue: true,
    }).catch(() => null);
    loading = Number(framed?.result?.value ?? 0);
    await send("Runtime.callFunctionOn", { objectId, functionDeclaration: HIDE_FIXED });
    await relayout(send);
  } else if (params.full_page) {
    // from the top, where a sticky header belongs
    await send("Runtime.evaluate", { expression: `scrollTo({ top: 0, behavior: "instant" })` });
  }
  const { cssVisualViewport: view, cssContentSize: content } = await send("Page.getLayoutMetrics");
  const zoom: number = view.zoom ?? 1;
  let clip: Clip;
  if (objectId) {
    const { model } = await send("DOM.getBoxModel", { objectId }).catch(() => {
      throw new CommandError("invalid", `The element ${params.selector} is not shown, so it has no picture.`);
    });
    const [x1, y1, , , x2, y2] = model.border as number[];
    clip = { x: x1 + view.pageX, y: y1 + view.pageY, width: x2 - x1, height: y2 - y1 };
  } else {
    clip = params.full_page
      ? { x: 0, y: 0, width: content.width, height: content.height }
      : { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight };
  }
  if (clip.width < 1 || clip.height < 1) {
    throw new CommandError("invalid", "There is nothing to picture: the element has no size.");
  }
  const cut = clip.height > MAX_HEIGHT;
  if (cut) clip.height = MAX_HEIGHT;
  const shown = clip.y >= view.pageY - 0.5 && clip.y + clip.height <= view.pageY + view.clientHeight - MARGIN + 0.5;
  const taken = shown
    ? await captureShown(send, clip, zoom)
    : ((await captureSlices(send, clip, zoom, objectId)) ?? (await captureShown(send, clip, zoom)));
  return {
    result: {
      width: Math.round(clip.width),
      height: Math.round(clip.height),
      scale: taken.scale,
      scaled_down: taken.scale < 1,
      bytes: taken.binary.length,
      ...(cut ? { cut: true } : {}),
      ...(loading ? { images_loading: loading } : {}),
    },
    binary: taken.binary,
  };
}

/** Pictures an area that the screen shows whole, halving the scale until it fits. */
async function captureShown(send: Send, clip: Clip, zoom: number): Promise<{ binary: Uint8Array; scale: number }> {
  let scale = 1;
  for (;;) {
    const { data } = await send("Page.captureScreenshot", {
      format: "png",
      // the clip is read in the window's pixels, which the browser's zoom makes differ from the page's
      clip: { x: clip.x * zoom, y: clip.y * zoom, width: clip.width * zoom, height: clip.height * zoom, scale },
      captureBeyondViewport: true,
    });
    const binary = decode(data);
    if (binary.length <= MAX_SCREENSHOT || scale <= 0.125) return { binary, scale };
    scale /= 2;
  }
}

/**
 * Pictures an area taller than the screen a screen at a time, scrolling the
 * page down between slices, and joins them. The browser pictures only what
 * the screen shows, and repeats it past the screen's bottom. Answers null
 * when the page does not scroll to the area, as when it is in a scrolled box.
 */
async function captureSlices(
  send: Send,
  clip: Clip,
  zoom: number,
  objectId: string | null,
): Promise<{ binary: Uint8Array; scale: number } | null> {
  const slices: { top: number; data: Uint8Array }[] = [];
  let covered = 0;
  let retakes = 0;
  const back = await scrolledBack(send);
  try {
    // the element's top, which moves when the page above it changes, as when its images load
    const top = async () => {
      if (!objectId) return clip.y;
      const { model } = await send("DOM.getBoxModel", { objectId });
      const { cssVisualViewport: view } = await send("Page.getLayoutMetrics");
      return (model.border[1] as number) + view.pageY;
    };
    while (covered < clip.height - 0.5) {
      await send("Runtime.evaluate", {
        expression: `scrollTo({ top: ${(await top()) + covered}, behavior: "instant" })`,
      });
      // a page's header shows once, at its top
      if (slices.length === 1 && !objectId)
        await send("Runtime.evaluate", { expression: `(${HIDE_FIXED}).call(null)` });
      await relayout(send);
      const start = await top();
      const { cssVisualViewport: view } = await send("Page.getLayoutMetrics");
      const from = start + covered;
      // all of the screen at the page's bottom, past which it does not scroll
      const bottom = view.pageY + Math.max(view.clientHeight - MARGIN, 100);
      const to = Math.min(start + clip.height, bottom > from + 0.5 ? bottom : view.pageY + view.clientHeight);
      if (from < view.pageY - 0.5 || to <= from) return null;
      const area = { x: clip.x * zoom, y: from * zoom, width: clip.width * zoom, height: (to - from) * zoom, scale: 1 };
      const { data } = await send("Page.captureScreenshot", { format: "png", clip: area });
      // again when the screen changed meanwhile, as when Chrome's debugging bar opens above the page
      const { cssVisualViewport: after } = await send("Page.getLayoutMetrics");
      if ((after.clientHeight !== view.clientHeight || after.pageY !== view.pageY) && ++retakes <= MAX_RETAKES)
        continue;
      slices.push({ top: covered, data: decode(data) });
      covered = to - start;
    }
  } finally {
    await send("Runtime.evaluate", { expression: back }).catch(() => {});
  }
  const pictures = await Promise.all(
    slices.map((slice) => createImageBitmap(new Blob([slice.data as BlobPart], { type: "image/png" }))),
  );
  // the window's pixels per CSS pixel
  const ratio = pictures[0].width / clip.width;
  let scale = Math.min(
    1,
    32_000 / (clip.height * ratio),
    Math.sqrt(MAX_PIXELS / (clip.width * clip.height * ratio ** 2)),
  );
  for (;;) {
    const canvas = new OffscreenCanvas(Math.round(clip.width * ratio * scale), Math.round(clip.height * ratio * scale));
    const drawn = canvas.getContext("2d")!;
    slices.forEach((slice, i) =>
      drawn.drawImage(
        pictures[i],
        0,
        Math.round(slice.top * ratio * scale),
        canvas.width,
        Math.round(pictures[i].height * scale),
      ),
    );
    const binary = new Uint8Array(await (await canvas.convertToBlob({ type: "image/png" })).arrayBuffer());
    if (binary.length <= MAX_SCREENSHOT || scale <= 0.125) return { binary, scale };
    scale /= 2;
  }
}

async function reload({ send, waitFor }: Target, params: Params): Promise<CommandResult> {
  const loaded = params.wait ? waitFor("Page.loadEventFired", LOAD_WITHIN) : null;
  await send("Page.reload", { ignoreCache: Boolean(params.hard) });
  if (!loaded) return { result: { reloaded: true } };
  const done = await loaded;
  // what fails right after the load is part of it
  if (done) await new Promise((resolve) => setTimeout(resolve, SETTLE));
  return { result: { reloaded: true, loaded: done } };
}

/** Opens a web address in the tab, and with `wait`, answers once it loaded. */
async function navigate({ send, waitFor }: Target, params: Params): Promise<CommandResult> {
  const url = String(params.url ?? "");
  if (!/^https?:\/\//i.test(url)) throw new CommandError("invalid", "The address must start with http:// or https://.");
  const loaded = waitFor("Page.loadEventFired", LOAD_WITHIN);
  const answer = await send("Page.navigate", { url });
  if (answer.errorText) throw new CommandError("browser_failed", `The page did not open: ${answer.errorText}`);
  return { result: { navigated: url, loaded: await loaded } };
}

/** Evaluates JavaScript in the page, awaiting a promise, and answers its value as JSON. */
async function evaluate({ send }: Target, params: Params): Promise<CommandResult> {
  const answer = await send("Runtime.evaluate", {
    expression: String(params.expression ?? ""),
    returnByValue: true,
    awaitPromise: true,
    userGesture: true,
    objectGroup: "pinrail",
    timeout: 10_000,
  });
  if (answer.exceptionDetails) {
    const thrown = answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text;
    return { result: { threw: fit(String(thrown), false) } };
  }
  const value = answer.result?.value;
  const json = value === undefined ? undefined : JSON.stringify(value);
  if (params.full) return { result: saved(answer.result?.type, value, json, answer.result?.description) };
  if (json !== undefined && json.length > MAX_SHOWN)
    return { result: { type: answer.result.type, cut: true, json: fit(json, false) } };
  return { result: { type: answer.result?.type, value: value ?? answer.result?.description ?? null } };
}

/** A body as text, cut at the limit, or described when it is not text. */
function bodyText(text: string, base64: boolean): Params {
  if (base64) return { binary: true, bytes: Math.floor((text.length * 3) / 4) };
  return { text: text.slice(0, MAX_BODY), cut: text.length > MAX_BODY, length: text.length };
}

async function body({ send }: Target, params: Params): Promise<CommandResult> {
  const requestId = String(params.key ?? "");
  const unavailable = (error: unknown) => ({ unavailable: (error as Error).message });
  const [sent, received] = await Promise.all([
    params.has_body
      ? send("Network.getRequestPostData", { requestId }).then((r) => bodyText(r.postData, false), unavailable)
      : null,
    send("Network.getResponseBody", { requestId }).then((r) => bodyText(r.body, r.base64Encoded), unavailable),
  ]);
  return { result: { ...(sent ? { request_body: sent } : {}), response_body: received } };
}

/** A command's options as the agent gave them, for the list of what it did. */
export function describe(command: Command): string {
  const { selector, request, key: _key, has_body: _has, ...options } = command.params as Params;
  const flags = Object.entries(options)
    .filter(([, value]) => value !== false && value !== undefined && value !== null)
    .map(([name, value]) => (value === true ? `--${name.replace(/_/g, "-")}` : `--${name} ${String(value)}`));
  return [selector ?? request, ...flags].filter(Boolean).join(" ");
}

/** The commands that read the page at another screen width when asked. */
const AT_WIDTH = ["dom", "styles", "eval"];

/** Waits until the page has laid itself out again, or a short while in a background tab. */
async function relayout(send: Target["send"]) {
  await send("Runtime.evaluate", {
    expression: `new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); setTimeout(done, ${RELAYOUT_WITHIN}); })`,
    awaitPromise: true,
  });
}

/** Runs a read with the page laid out at a screen width, and puts the tab back as it was after. */
async function atWidth(target: Target, width: number, run: () => Promise<CommandResult>): Promise<CommandResult> {
  const { send } = target;
  try {
    await send("Emulation.setDeviceMetricsOverride", { width, height: 0, deviceScaleFactor: 0, mobile: false });
    await relayout(send);
    const answer = await run();
    return { ...answer, result: { ...(answer.result as object), screen_width: width } };
  } finally {
    await send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  }
}

function command(target: Target, asked: Command, dialogs: DialogContext): Promise<CommandResult> {
  const width = Number(asked.params.width);
  if (AT_WIDTH.includes(asked.command) && asked.params.width != null && width > 0)
    return atWidth(target, width, () => commandNow(target, asked, dialogs));
  return commandNow(target, asked, dialogs);
}

function commandNow(target: Target, { command, params }: Command, dialogs: DialogContext): Promise<CommandResult> {
  switch (command) {
    case "dom":
      return dom(target, params);
    case "styles":
      return styles(target, params);
    case "screenshot":
      return screenshot(target, params);
    case "reload":
      return reload(target, params);
    case "body":
      return body(target, params);
    case "navigate":
      return navigate(target, params);
    case "click":
      return click(target, element, params);
    case "hover":
      return hover(target, element, params);
    case "type":
      return typeText(target, element, params);
    case "press":
      return pressKey(target, element, params);
    case "select":
      return selectOption(target, element, params);
    case "upload":
      return uploadFiles(target, element, params);
    case "drag":
      return dragElement(target, element, params);
    case "dialog":
      return handleDialog(target, params, dialogs);
    case "eval":
      return evaluate(target, params);
    default:
      throw new CommandError("invalid", `This extension does not know the command ${command}.`);
  }
}

/** Reads an element's framework component and source file in the page's world, without the debugger. */
/** Runs `work` with the tab's debugger attached. */
export type WithDebugger = <T>(work: (target: Target) => Promise<T>) => Promise<T>;

/** Reads the source of an element from the page's world; with `withDebugger`,
 *  in full capture or when the agent asks, adds what the debugger knows. */
export async function runSourceCommand(
  tabId: number,
  params: Params,
  withDebugger?: WithDebugger,
): Promise<CommandResult> {
  const selector = String(params.selector ?? "");
  if (!selector.trim()) throw new CommandError("invalid", "Name the element with a selector.");
  const found = await lookupInPage(tabId, 0, selector);
  if (!found) throw new CommandError("browser_failed", "The page did not answer.");
  if (!found.ok) {
    if (found.error === "invalid")
      throw new CommandError("invalid", `${JSON.stringify(selector)} is not a valid selector.`);
    throw new CommandError("not_found", `No element matches ${selector}.`);
  }
  if (!withDebugger) return { result: { selector, matches: found.matches, component: found.component } };
  const { component, listeners } = await withDebugger((target) => debuggerSource(target, selector, found.component));
  return {
    result: { selector, matches: found.matches, component, ...(listeners.length ? { listeners } : {}) },
  };
}

/** The commands that send mouse or key events through the debugger. */
const INPUT = ["click", "hover", "type", "press", "drag"];

/** Runs a command of the app on a shared tab. */
export async function runCommand(
  target: Target,
  asked: Command,
  dialogs: DialogContext = { get: () => undefined, clear: () => {} },
): Promise<CommandResult> {
  // Chrome drops the mouse presses and keys sent to a tab in the background
  // that was never shown, as an agent's own tab is; with focus emulation,
  // the page takes them as it does in front
  const input = INPUT.includes(asked.command);
  try {
    if (input) await target.send("Emulation.setFocusEmulationEnabled", { enabled: true });
    return await command(target, asked, dialogs);
  } finally {
    if (input) void target.send("Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => {});
    // the page's values that the command held
    void target.send("Runtime.releaseObjectGroup", { objectGroup: "pinrail" }).catch(() => {});
  }
}
