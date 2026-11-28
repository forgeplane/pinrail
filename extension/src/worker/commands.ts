// The commands that the Pinrail app sends for an agent: reading the page's
// elements, styles and accessibility tree, taking a screenshot, reloading,
// and fetching the body of a request. Each goes to the shared tab through
// the browser's debugger protocol.

import { axOutline, outline, type AxNode, type DomNode } from "../shared/outline";
import type { Params, Send, Target } from "./debuggee";
import { CommandError, type Command, type CommandResult } from "./link";

/** The most characters of an element's HTML in one answer. */
const MAX_HTML = 64 * 1024;
/** The most characters of a body in one answer. */
const MAX_BODY = 256 * 1024;
/** The most bytes of a screenshot, past which it is scaled down. */
const MAX_SCREENSHOT = 4 * 1024 * 1024;
/** How long a reload waits for the page to load, in milliseconds. */
const LOAD_WITHIN = 25_000;
/** How long after the load the page's errors may still arrive. */
const SETTLE = 300;

/** The element a selector names, as the protocol's id of it. Shadow roots are joined with ` >>> `. */
async function element(send: Send, selector: string): Promise<{ objectId: string; matches: number }> {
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
    return { result: { ...about, html: html.slice(0, MAX_HTML), cut: html.length > MAX_HTML, length: html.length } };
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

/** Where a rule is written: its file and line, or what holds it. */
function source(rule: Params, sheets: Map<string, Params>): string {
  if (rule.origin === "user-agent") return "the browser";
  const sheet = sheets.get(rule.styleSheetId);
  const line = rule.selectorList?.range?.startLine ?? rule.style?.range?.startLine;
  if (!sheet?.sourceURL) return sheet?.isInline ? "a <style> element" : "a style sheet made by a script";
  // a <style> element's lines count from where it starts in the page
  const at = line === undefined ? "" : `:${line + 1 + (sheet.isInline ? (sheet.startLine ?? 0) : 0)}`;
  return `${sheet.sourceURL}${at}`;
}

/** The properties a style writes out, without the ones a shorthand implies. */
function declared(style: Params | undefined): Record<string, string> {
  const properties: Record<string, string> = {};
  for (const property of style?.cssProperties ?? []) {
    if (property.text === undefined || property.disabled || property.parsedOk === false) continue;
    properties[property.name] = property.important ? `${property.value} !important` : property.value;
  }
  return properties;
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
  const sheets = new Map(added.map((event) => [event.header.styleSheetId as string, event.header as Params]));
  const [{ computedStyle }, matched] = await Promise.all([
    send("CSS.getComputedStyleForNode", { nodeId }),
    send("CSS.getMatchedStylesForNode", { nodeId }),
  ]);
  const rules = ((matched.matchedCSSRules ?? []) as Params[])
    .filter(({ rule }) => rule.origin !== "user-agent")
    .map(({ rule }) => ({
      selector: rule.selectorList?.text ?? "",
      source: source(rule, sheets),
      properties: declared(rule.style),
    }));
  const inline = declared(matched.inlineStyle);
  const wanted: string[] | undefined = Array.isArray(params.properties) ? params.properties : undefined;
  // without a list, the properties that the page's own rules set
  const names = wanted ?? [
    ...new Set([...rules.flatMap((rule) => Object.keys(rule.properties)), ...Object.keys(inline)]),
  ];
  const all = new Map((computedStyle as { name: string; value: string }[]).map((p) => [p.name, p.value]));
  const computed: Record<string, string> = {};
  for (const name of names) {
    const value = all.get(name);
    if (value !== undefined) computed[name] = value;
    // a shorthand is computed as the properties it stands for
    else for (const [long, value] of all) if (long.startsWith(`${name}-`)) computed[long] = value;
  }
  const keep = (properties: Record<string, string>) =>
    wanted ? Object.fromEntries(Object.entries(properties).filter(([name]) => wanted.includes(name))) : properties;
  return {
    result: {
      selector,
      matches,
      computed,
      inline: keep(inline),
      // the rule that wins comes last, as in the cascade
      rules: rules
        .map((rule) => ({ ...rule, properties: keep(rule.properties) }))
        .filter((rule) => Object.keys(rule.properties).length > 0),
    },
  };
}

function decode(base64: string): Uint8Array {
  const text = atob(base64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

async function screenshot({ send }: Target, params: Params): Promise<CommandResult> {
  let clip: { x: number; y: number; width: number; height: number };
  if (params.selector) {
    const { objectId } = await element(send, String(params.selector));
    await send("DOM.scrollIntoViewIfNeeded", { objectId }).catch(() => {});
    const { model } = await send("DOM.getBoxModel", { objectId }).catch(() => {
      throw new CommandError("invalid", `The element ${params.selector} is not shown, so it has no picture.`);
    });
    const { cssVisualViewport: view } = await send("Page.getLayoutMetrics");
    const [x1, y1, , , x2, y2] = model.border as number[];
    clip = { x: x1 + view.pageX, y: y1 + view.pageY, width: x2 - x1, height: y2 - y1 };
  } else {
    const { cssVisualViewport: view, cssContentSize: content } = await send("Page.getLayoutMetrics");
    clip = params.full_page
      ? { x: 0, y: 0, width: content.width, height: content.height }
      : { x: view.pageX, y: view.pageY, width: view.clientWidth, height: view.clientHeight };
  }
  if (clip.width < 1 || clip.height < 1) {
    throw new CommandError("invalid", "There is nothing to picture: the element has no size.");
  }
  let scale = 1;
  for (;;) {
    const { data } = await send("Page.captureScreenshot", {
      format: "png",
      clip: { ...clip, scale },
      captureBeyondViewport: true,
    });
    const binary = decode(data);
    if (binary.length <= MAX_SCREENSHOT || scale <= 0.125) {
      return {
        result: {
          width: Math.round(clip.width),
          height: Math.round(clip.height),
          scale,
          scaled_down: scale < 1,
          bytes: binary.length,
        },
        binary,
      };
    }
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

/** The most an evaluation's result may be, as JSON. */
const MAX_RESULT = 64 * 1024;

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
    return { result: { threw: String(thrown).slice(0, MAX_RESULT) } };
  }
  const value = answer.result?.value;
  const json = value === undefined ? undefined : JSON.stringify(value);
  if (json !== undefined && json.length > MAX_RESULT)
    return { result: { type: answer.result.type, cut: true, json: json.slice(0, MAX_RESULT) } };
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

function command(target: Target, { command, params }: Command): Promise<CommandResult> {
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
    case "eval":
      return evaluate(target, params);
    default:
      throw new CommandError("invalid", `This extension does not know the command ${command}.`);
  }
}

/** Runs a command of the app on a shared tab. */
export async function runCommand(target: Target, asked: Command): Promise<CommandResult> {
  try {
    return await command(target, asked);
  } finally {
    // the page's values that the command held
    void target.send("Runtime.releaseObjectGroup", { objectGroup: "pinrail" }).catch(() => {});
  }
}
