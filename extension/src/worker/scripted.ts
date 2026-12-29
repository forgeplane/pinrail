// The commands that a light share runs without the browser's debugger:
// the outline and HTML of an element and JavaScript, run in the page; a
// picture of what the tab shows; and reloading or opening a page through
// the tabs. Chrome refuses its debugger on a page where another extension
// has a frame, as password managers do, and shows its debugging bar while
// it is attached, so a light share uses it only for what needs it.

import { hasDebugger } from "../shared/debugger";
import { outline, type DomNode } from "../shared/outline";
import { captureScreenshot } from "./captureTab";
import type { Params } from "./debuggee";
import { fit, MAX_SAVED, MAX_SHOWN, saved } from "./fit";
import { CommandError, type Command, type CommandResult } from "./link";
import { readStyles } from "./pageStyles";
import { runScripted } from "./scriptedActions";
import { pictureOf, type MayShow } from "./visibleTab";

/** The most bytes of a screenshot; a larger one is scaled down by the debugger. */
const MAX_SCREENSHOT = 4 * 1024 * 1024;
/** How long a reload or a new page has to load, in milliseconds. */
const LOAD_WITHIN = 25_000;
/** How long after the load the page's errors may still arrive. */
const SETTLE = 300;
/** How long a screenshot waits for the page to draw its latest change, in milliseconds. */
const DRAWN_WITHIN = 2_000;
/** How long JavaScript in the page may run, in milliseconds. */
const EVAL_WITHIN = 10_000;

type Found<T> = { ok: true; matches: number; value: T } | { ok: false; error: "invalid" | "not_found" };

/** Runs in the page: the element a selector names, with shadow roots joined by ` >>> `, as an outline's nodes or as HTML. */
function readElement(parts: string[], html: boolean, depth: number, maxHtml: number): Found<unknown> {
  let root: ParentNode = document;
  let found: Element | null = null;
  let matches = 0;
  try {
    for (const part of parts) {
      matches = root.querySelectorAll(part).length;
      found = root.querySelector(part);
      if (!found) return { ok: false, error: "not_found" };
      root = found.shadowRoot ?? found;
    }
  } catch {
    return { ok: false, error: "invalid" };
  }
  if (!found) return { ok: false, error: "not_found" };
  if (html) {
    const text = found.outerHTML;
    return { ok: true, matches, value: { html: text.slice(0, maxHtml), length: text.length } };
  }
  // the outline keeps a few hundred nodes, so a page's thousands are not sent
  let budget = 5000;
  const describe = (node: Node, left: number): Record<string, unknown> => {
    budget--;
    const described: Record<string, unknown> = {
      nodeType: node.nodeType,
      nodeName: node.nodeName,
      localName: node instanceof Element ? node.localName : "",
      nodeValue: node.nodeType === Node.TEXT_NODE ? (node.nodeValue ?? "").slice(0, 200) : "",
      childNodeCount: node.childNodes.length,
    };
    if (node instanceof Element) {
      described.attributes = [...node.attributes].flatMap((a) => [a.name, a.value]);
      if (node.shadowRoot && left > 0)
        described.shadowRoots = [{ ...describe(node.shadowRoot, left - 1), shadowRootType: node.shadowRoot.mode }];
    }
    if (node instanceof HTMLIFrameElement && left > 0) {
      try {
        if (node.contentDocument) described.contentDocument = describe(node.contentDocument, left - 1);
      } catch {
        // a frame of another site stays closed
      }
    }
    if (left > 0 && budget > 0)
      described.children = [...node.childNodes]
        .filter((child) => child.nodeType === Node.ELEMENT_NODE || child.nodeType === Node.TEXT_NODE)
        .map((child) => describe(child, left - 1));
    return described;
  };
  return { ok: true, matches, value: describe(found, depth) };
}

type Evaluated = { csp: true } | { threw: string } | { type: string; json?: string; description?: string };

/** Runs in the page: evaluates an expression in its global scope, awaiting a promise. */
async function evaluateInPage(expression: string): Promise<Evaluated> {
  let value: unknown;
  try {
    value = (0, eval)(expression);
    if (value && typeof (value as { then?: unknown }).then === "function") value = await value;
  } catch (error) {
    // a page whose policy forbids eval is evaluated by the debugger
    if (error instanceof EvalError && /unsafe-eval|Content Security Policy|blocked by CSP/i.test(error.message))
      return { csp: true };
    if (!(error instanceof Error)) return { threw: String(error) };
    // Firefox's stack leaves out the message
    const said = String(error);
    return { threw: !error.stack || error.stack.includes(said) ? (error.stack ?? said) : `${said}\n${error.stack}` };
  }
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    json = undefined;
  }
  return { type: typeof value, json, description: json === undefined ? String(value) : undefined };
}

async function inPage<A extends unknown[], R>(
  tabId: number,
  func: (...args: A) => R,
  args: A,
  world: "MAIN" | "ISOLATED" = "MAIN",
): Promise<Awaited<R>> {
  const [ran] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, world, func, args });
  if (!ran) throw new CommandError("browser_failed", "The page did not answer.");
  // Firefox answers with what the script threw, where Chrome throws it
  const threw = (ran as { error?: { message?: string } }).error;
  if (threw) throw new CommandError("browser_failed", threw.message ?? String(threw));
  return ran.result as Awaited<R>;
}

async function dom(tabId: number, params: Params): Promise<CommandResult> {
  const selector: string = params.selector || "body";
  const parts = selector.split(">>>").map((part) => part.trim());
  const depth = Math.max(1, Math.min(Number(params.depth) || 4, 20));
  const found = await inPage(tabId, readElement, [
    parts,
    Boolean(params.html),
    depth,
    params.full ? MAX_SAVED : MAX_SHOWN,
  ]);
  if (!found.ok) {
    if (found.error === "invalid")
      throw new CommandError("invalid", `${JSON.stringify(selector)} is not a valid selector.`);
    throw new CommandError("not_found", `No element matches ${selector}.`);
  }
  const about = { selector, matches: found.matches };
  if (params.html) {
    const { html, length } = found.value as { html: string; length: number };
    const kept = fit(html, Boolean(params.full));
    return { result: { ...about, html: kept, cut: kept.length < length, length } };
  }
  return { result: { ...about, depth, ...outline(found.value as DomNode) } };
}

/** Runs in Firefox's world for the extension's scripts, where a page's policy
 *  does not reach: evaluates an expression with the page's globals in scope. */
async function evaluateOutside(expression: string): Promise<Evaluated> {
  let value: unknown;
  try {
    // the page's own window, whose eval is the one the policy forbids
    value = (0, eval)(`with (window.wrappedJSObject) {${expression}\n}`);
    if (value && typeof (value as { then?: unknown }).then === "function") value = await value;
  } catch (error) {
    const { name, message } = error as Error;
    return { threw: message === undefined ? String(error) : `${name}: ${message}` };
  }
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    json = undefined;
  }
  return { type: typeof value, json, description: json === undefined ? String(value) : undefined };
}

/** Evaluates JavaScript in the page, or answers null where the page's policy forbids it. */
async function evaluate(tabId: number, params: Params): Promise<CommandResult | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new CommandError("browser_timeout", "The JavaScript did not finish within 10 seconds.")),
      EVAL_WITHIN,
    );
  });
  const expression = String(params.expression ?? "");
  const run = async () => {
    const answer = await inPage(tabId, evaluateInPage, [expression]);
    return "csp" in answer && !hasDebugger() ? inPage(tabId, evaluateOutside, [expression], "ISOLATED") : answer;
  };
  const answer = await Promise.race([run(), late]).finally(() => clearTimeout(timer));
  if ("csp" in answer) return null;
  if ("threw" in answer) return { result: { threw: fit(answer.threw, false) } };
  const value = answer.json === undefined ? undefined : JSON.parse(answer.json);
  if (params.full) return { result: saved(answer.type, value, answer.json, answer.description) };
  if (answer.json !== undefined && answer.json.length > MAX_SHOWN)
    return { result: { type: answer.type, cut: true, json: fit(answer.json, false) } };
  return { result: { type: answer.type, value: value ?? answer.description ?? null } };
}

function decode(base64: string): Uint8Array {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

/** Runs in the page: resolves once it has drawn a frame after this call,
 *  or after `within` milliseconds. */
function drawn(within: number): Promise<void> {
  return new Promise((done) => {
    requestAnimationFrame(() => requestAnimationFrame(() => done()));
    setTimeout(done, within);
  });
}

/** Pictures what the tab shows, or answers null when Chrome cannot: the tab
 *  is not in front all the while, or the picture is too large. */
async function screenshot(tabId: number, mayShow: MayShow): Promise<CommandResult | null> {
  const tab = await chrome.tabs.get(tabId);
  if (!tab.active) return null;
  // the capture is of the last frame drawn: let the page draw its latest change first
  await inPage(tabId, drawn, [DRAWN_WITHIN]);
  const picture = await pictureOf(tabId, mayShow).catch(() => null);
  if (!picture) return null;
  const { dataUrl } = picture;
  const binary = decode(dataUrl.slice(dataUrl.indexOf(",") + 1));
  if (binary.length > MAX_SCREENSHOT) return null;
  const view = await inPage(tabId, () => ({ width: innerWidth, height: innerHeight }), []);
  return {
    result: { width: view.width, height: view.height, scale: 1, scaled_down: false, bytes: binary.length },
    binary,
  };
}

/** Resolves once the tab starts loading again and finishes, with whether it did within the time. */
function loaded(tabId: number): Promise<boolean> {
  return new Promise((resolve) => {
    let started = false;
    const done = (value: boolean) => {
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(listener);
      resolve(value);
    };
    const listener = (id: number, change: { status?: string }) => {
      if (id !== tabId) return;
      if (change.status === "loading") started = true;
      else if (change.status === "complete" && started) done(true);
    };
    const timer = setTimeout(() => done(false), LOAD_WITHIN);
    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function reload(tabId: number, params: Params): Promise<CommandResult> {
  const load = params.wait ? loaded(tabId) : null;
  await chrome.tabs.reload(tabId, { bypassCache: Boolean(params.hard) });
  if (!load) return { result: { reloaded: true } };
  const done = await load;
  // what fails right after the load is part of it
  if (done) await new Promise((resolve) => setTimeout(resolve, SETTLE));
  return { result: { reloaded: true, loaded: done } };
}

async function navigate(tabId: number, params: Params): Promise<CommandResult> {
  const url = String(params.url ?? "");
  if (!/^https?:\/\//i.test(url)) throw new CommandError("invalid", "The address must start with http:// or https://.");
  const load = loaded(tabId);
  await chrome.tabs.update(tabId, { url });
  return { result: { navigated: url, loaded: await load } };
}

/** The commands that no browser without a debugger can run. */
const DEBUGGER_ONLY = ["throttle", "body", "upload", "dialog"];

/** Names what a command asks for that only the debugger can do, for a browser without one, or null. */
export function onlyWithDebugger({ command, params }: Pick<Command, "command" | "params">): string | null {
  if (DEBUGGER_ONLY.includes(command)) return `pinrail browser ${command}`;
  if (params.width != null) return "Another screen width";
  if (params.scheme) return "Another color scheme";
  if (command === "dom" && params.a11y) return "The accessibility tree";
  return null;
}

/** Runs a command on a light share's tab without the debugger, or answers
 *  null when it needs the debugger. A screenshot shows only pages that
 *  `mayShow` allows. */
export async function runWithoutDebugger(
  tabId: number,
  { command, params }: Command,
  mayShow: MayShow,
): Promise<CommandResult | null> {
  // another screen width is emulated through the debugger
  if (params.width != null) return null;
  if (!hasDebugger()) {
    const acted = await runScripted(tabId, command, params);
    if (acted) return acted;
  }
  switch (command) {
    case "dom":
      return params.a11y ? null : dom(tabId, params);
    case "styles":
      return hasDebugger() ? null : readStyles(tabId, params);
    case "eval":
      return evaluate(tabId, params);
    case "screenshot":
      if (!hasDebugger()) return captureScreenshot(tabId, params);
      // an element, the whole page, or another width or color scheme needs the debugger
      return params.selector || params.full_page || params.width || params.scheme ? null : screenshot(tabId, mayShow);
    case "reload":
      return reload(tabId, params);
    case "navigate":
      return navigate(tabId, params);
    default:
      return null;
  }
}

/** Runs in the page: the extensions whose frames are on it. */
function extensionFrames(): string[] {
  const ids = new Set<string>();
  const search = (root: ParentNode) => {
    for (const frame of root.querySelectorAll("iframe")) {
      const match = /^chrome-extension:\/\/([a-p]{32})\//.exec(frame.src);
      if (match) ids.add(match[1]);
    }
    for (const element of root.querySelectorAll("*")) if (element.shadowRoot) search(element.shadowRoot);
  };
  search(document);
  return [...ids];
}

/** Says why Chrome refused the debugger when another extension's frame on the page is the reason, or null. */
export async function debuggerRefusal(tabId: number, message: string, what: string): Promise<string | null> {
  if (!/chrome-extension:\/\/ URL of different extension/i.test(message)) return null;
  const [id] = await inPage(tabId, extensionFrames, []).catch(() => [] as string[]);
  const which = id ? ` (${id})` : "";
  return (
    `Another extension${which} has a frame on this page, so Chrome blocks Pinrail's debugger. ` +
    `${what} needs the debugger: turn that extension off for this site in chrome://extensions.`
  );
}
