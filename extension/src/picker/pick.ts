// Builds what a pick holds from the page: the element's selector, its
// markup, its accessible role and name, its place and its styles, or a
// region's rectangle and the elements that it mostly covers.

import type { ElementDetails, ElementPick, ElementSummary, Frame, PickContext, Rect, RegionPick } from "../shared/pick";
import { selectorFor } from "./selector";

const MAX_ATTRIBUTES = 20;
const MAX_VALUE = 200;
const MAX_HTML = 2048;
/** The most elements that a region records. */
export const MAX_REGION_ELEMENTS = 5;

const STYLES = [
  "display",
  "position",
  "width",
  "height",
  "margin",
  "padding",
  "gap",
  "color",
  "background-color",
  "font-family",
  "font-size",
  "font-weight",
  "line-height",
  "z-index",
  "overflow",
  "opacity",
];

/** The roles that elements have without a `role` attribute. */
const ROLES: Record<string, string> = {
  article: "article",
  aside: "complementary",
  button: "button",
  dialog: "dialog",
  footer: "contentinfo",
  form: "form",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  header: "banner",
  li: "listitem",
  main: "main",
  nav: "navigation",
  ol: "list",
  option: "option",
  progress: "progressbar",
  table: "table",
  td: "cell",
  textarea: "textbox",
  th: "columnheader",
  tr: "row",
  ul: "list",
};

const INPUT_ROLES: Record<string, string> = {
  button: "button",
  checkbox: "checkbox",
  image: "button",
  number: "spinbutton",
  radio: "radio",
  range: "slider",
  reset: "button",
  search: "searchbox",
  submit: "button",
};

/** The roles whose accessible name is their text when nothing else names them. */
const NAMED_BY_TEXT = new Set([
  "button",
  "cell",
  "checkbox",
  "columnheader",
  "heading",
  "link",
  "listitem",
  "menuitem",
  "option",
  "radio",
  "row",
  "tab",
]);

/** A pick of one element. `frame` is the iframe that holds it, if one does. */
export function elementPick(element: Element, page: PickContext["page"], frame?: Frame): ElementPick {
  const view = element.ownerDocument.defaultView!;
  const box = element.getBoundingClientRect();
  const rect = { x: box.left + view.scrollX, y: box.top + view.scrollY, width: box.width, height: box.height };
  return { kind: "element", ...describe(element), ...context(view, rect, page, frame) };
}

/**
 * A pick of a region. `area` is the rectangle in the coordinates of the
 * document's viewport, and `ignore` names the elements that are not the
 * page's own.
 */
export function regionPick(
  document: Document,
  area: Rect,
  page: PickContext["page"],
  frame?: Frame,
  ignore: (element: Element) => boolean = () => false,
): RegionPick {
  const view = document.defaultView!;
  const rect = { ...area, x: area.x + view.scrollX, y: area.y + view.scrollY };
  const elements = mostlyCovered(document, area, ignore).map(summarize);
  return { kind: "region", elements, ...context(view, rect, page, frame) };
}

function context(view: Window, rect: Rect, page: PickContext["page"], frame?: Frame): PickContext {
  return {
    ...(frame ? { frame } : {}),
    rect: round(rect),
    viewport: { width: view.innerWidth, height: view.innerHeight },
    device_pixel_ratio: view.devicePixelRatio,
    scroll: { x: Math.round(view.scrollX), y: Math.round(view.scrollY) },
    page,
  };
}

function round(rect: Rect): Rect {
  const tenth = (value: number) => Math.round(value * 10) / 10;
  return { x: tenth(rect.x), y: tenth(rect.y), width: tenth(rect.width), height: tenth(rect.height) };
}

function summarize(element: Element): ElementSummary {
  return {
    selector: selectorFor(element),
    tag: element.localName,
    id: element.id || null,
    classes: Array.from(element.classList),
  };
}

function describe(element: Element): ElementDetails {
  const attributes: Record<string, string> = {};
  for (const attribute of Array.from(element.attributes)) {
    if (attribute.name === "id" || attribute.name === "class") continue;
    if (Object.keys(attributes).length === MAX_ATTRIBUTES) break;
    attributes[attribute.name] = cut(attribute.value, MAX_VALUE);
  }
  const computed = element.ownerDocument.defaultView!.getComputedStyle(element);
  const styles: Record<string, string> = {};
  for (const property of STYLES) styles[property] = computed.getPropertyValue(property);
  const role = roleOf(element);
  return {
    ...summarize(element),
    attributes,
    text: cut(textOf(element), MAX_VALUE),
    html: htmlOf(element),
    role,
    name: nameOf(element, role),
    styles,
  };
}

function cut(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** The element's text as the page shows it, with runs of white space as one space. */
function textOf(element: Element): string {
  // innerText leaves out hidden text, where the browser has a layout
  const text = (element as HTMLElement).innerText ?? element.textContent ?? "";
  return text.replace(/\s+/g, " ").trim();
}

/**
 * The element's outer HTML in at most 2 KB. Past that, the deepest children
 * are replaced with an ellipsis first, then the children above them.
 */
function htmlOf(element: Element): string {
  const whole = element.outerHTML;
  if (whole.length <= MAX_HTML) return whole;
  for (let depth = 3; depth >= 0; depth--) {
    const html = (shallow(element, depth) as Element).outerHTML;
    if (html.length <= MAX_HTML) return html;
  }
  return cut(whole, MAX_HTML);
}

/** A copy of `node` with the children below `depth` levels replaced with an ellipsis. */
function shallow(node: Node, depth: number): Node {
  const copy = node.cloneNode(false);
  if (depth === 0) {
    if (node.hasChildNodes()) copy.appendChild(node.ownerDocument!.createTextNode("…"));
    return copy;
  }
  for (const child of Array.from(node.childNodes)) {
    copy.appendChild(child.nodeType === 1 ? shallow(child, depth - 1) : child.cloneNode(false));
  }
  return copy;
}

function roleOf(element: Element): string | null {
  const explicit = element.getAttribute("role")?.trim().split(/\s+/)[0];
  if (explicit) return explicit;
  const tag = element.localName;
  if (tag === "a" || tag === "area") return element.hasAttribute("href") ? "link" : null;
  if (tag === "img") return element.getAttribute("alt") === "" ? "presentation" : "img";
  if (tag === "select") return element.hasAttribute("multiple") ? "listbox" : "combobox";
  if (tag === "input") {
    const type = (element.getAttribute("type") ?? "text").toLowerCase();
    return type === "hidden" ? null : (INPUT_ROLES[type] ?? "textbox");
  }
  return ROLES[tag] ?? null;
}

/** The element's accessible name, from the sources that name most elements. */
function nameOf(element: Element, role: string | null): string | null {
  const document = element.ownerDocument;
  const tag = element.localName;
  const labelledBy = (element.getAttribute("aria-labelledby") ?? "")
    .split(/\s+/)
    .map((id) => (id ? document.getElementById(id) : null))
    .map((label) => (label ? textOf(label) : ""))
    .filter(Boolean)
    .join(" ");
  const candidates = [labelledBy, element.getAttribute("aria-label")];
  if (tag === "input" || tag === "select" || tag === "textarea") {
    const labels = Array.from((element as HTMLInputElement).labels ?? []);
    candidates.push(labels.map(textOf).join(" "));
    const type = element.getAttribute("type")?.toLowerCase() ?? "";
    if (["button", "submit", "reset"].includes(type)) candidates.push(element.getAttribute("value"));
  }
  candidates.push(element.getAttribute("alt"));
  if (role && NAMED_BY_TEXT.has(role)) candidates.push(textOf(element));
  candidates.push(element.getAttribute("title"), element.getAttribute("placeholder"));
  const name = candidates.map((candidate) => candidate?.replace(/\s+/g, " ").trim()).find(Boolean);
  return name ? cut(name, MAX_VALUE) : null;
}

/**
 * The outermost elements that `area` covers by more than half, in document
 * order, at most five. An element that is covered stands for its children.
 */
function mostlyCovered(document: Document, area: Rect, ignore: (element: Element) => boolean): Element[] {
  const found: Element[] = [];
  const visit = (parent: ParentNode) => {
    for (const child of Array.from(parent.children)) {
      if (found.length === MAX_REGION_ELEMENTS) return;
      if (ignore(child)) continue;
      const box = child.getBoundingClientRect();
      const size = box.width * box.height;
      const width = Math.min(box.right, area.x + area.width) - Math.max(box.left, area.x);
      const height = Math.min(box.bottom, area.y + area.height) - Math.max(box.top, area.y);
      // an element the page hides, such as a menu for small screens, is not
      // what the person sees there; a visible one inside it still is
      const seen = child.checkVisibility?.({ visibilityProperty: true, opacityProperty: true }) ?? true;
      if (seen && size > 0 && width > 0 && height > 0 && width * height > size / 2) {
        found.push(child);
        continue;
      }
      visit(child);
      if (child.shadowRoot) visit(child.shadowRoot);
    }
  };
  // the body itself is never the answer: a region that covers it names its children
  visit(document.body ?? document.documentElement);
  return found;
}
