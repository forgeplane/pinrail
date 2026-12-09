// A compact outline of a part of the page, for an agent to read: of the
// elements, from the tree that the browser's debugger protocol describes,
// and of the accessibility tree.

/** How many nodes one outline holds. */
export const MAX_NODES = 400;
/** The most characters of an element's own text. */
const MAX_TEXT = 80;
/** The attributes that tell what an element is for. */
const KEPT_ATTRIBUTES = [
  "type",
  "name",
  "href",
  "src",
  "alt",
  "title",
  "role",
  "aria-label",
  "for",
  "value",
  "placeholder",
  "data-testid",
  "disabled",
  "checked",
];
/** The elements that run inside a line of text, whose text joins their parent's. */
const INLINE = [
  "a",
  "abbr",
  "b",
  "cite",
  "code",
  "em",
  "i",
  "kbd",
  "mark",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "time",
  "u",
  "var",
];
/** The elements whose insides say nothing of the page's structure. */
const CLOSED = ["script", "style", "svg", "noscript", "template"];

/** A node as `DOM.describeNode` gives it. */
export type DomNode = {
  nodeType: number;
  nodeName: string;
  localName?: string;
  nodeValue?: string;
  childNodeCount?: number;
  children?: DomNode[];
  attributes?: string[];
  shadowRoots?: DomNode[];
  /** `user-agent` for the insides the browser gives an element such as an input */
  shadowRootType?: string;
  contentDocument?: DomNode;
};

/** An element in an outline. */
export type OutlineNode = {
  tag: string;
  id?: string;
  classes?: string[];
  attributes?: Record<string, string>;
  /** the element's own text */
  text?: string;
  children?: OutlineNode[];
  /** how many children the outline leaves out */
  more?: number;
};

export type Outline = {
  root: OutlineNode;
  nodes: number;
  /** whether the outline stopped at `MAX_NODES` */
  cut: boolean;
  /** selectors of elements whose children were left out, to ask for next */
  deeper: string[];
};

const ELEMENT = 1;
const TEXT = 3;

function attributesOf(node: DomNode): Record<string, string> {
  const all: Record<string, string> = {};
  const flat = node.attributes ?? [];
  for (let i = 0; i + 1 < flat.length; i += 2) all[flat[i]] = flat[i + 1];
  return all;
}

/** A short selector for an outlined element: its tag with its id, or its classes. */
export function shortSelector(node: OutlineNode): string {
  if (node.id) return `${node.tag}#${node.id}`;
  return [node.tag, ...(node.classes ?? []).slice(0, 2)].join(".");
}

/** The outline of the element `node` and what `DOM.describeNode` gave under it. */
/** The text of an inline element that holds only text, or null. */
function inlineText(node: DomNode): string | null {
  if (!node.children || node.shadowRoots?.some((root) => root.shadowRootType !== "user-agent")) return null;
  let text = "";
  for (const child of node.children) {
    if (child.nodeType === TEXT) text += child.nodeValue ?? "";
    else if (child.nodeType === ELEMENT) return null;
  }
  return text;
}

/** Whether an element has no id, class or telling attribute of its own. */
function saysOnlyItsText(node: DomNode): boolean {
  const attributes = attributesOf(node);
  return !attributes.id && !attributes.class?.trim() && !KEPT_ATTRIBUTES.some((name) => name in attributes);
}

export function outline(node: DomNode, limit = MAX_NODES): Outline {
  let nodes = 0;
  let cut = false;
  const deeper: string[] = [];

  const build = (from: DomNode, tag: string): OutlineNode => {
    nodes += 1;
    const attributes = attributesOf(from);
    const built: OutlineNode = { tag };
    if (attributes.id) built.id = attributes.id;
    const classes = (attributes.class ?? "").split(/\s+/).filter(Boolean);
    if (classes.length) built.classes = classes;
    const kept = Object.fromEntries(
      KEPT_ATTRIBUTES.filter((name) => name in attributes).map((n) => [n, attributes[n]]),
    );
    if (Object.keys(kept).length) built.attributes = kept;

    const inside: [DomNode, string][] = [];
    for (const root of from.shadowRoots ?? []) {
      if (root.shadowRootType !== "user-agent") inside.push([root, "#shadow-root"]);
    }
    if (from.contentDocument) inside.push([from.contentDocument, "#document"]);
    // the text reads as the page shows it: an inline element's text joins
    // its line, and an element that says no more than its text is left out
    let text = "";
    for (const child of from.children ?? []) {
      if (child.nodeType === TEXT) {
        text += child.nodeValue ?? "";
        continue;
      }
      if (child.nodeType !== ELEMENT) continue;
      const name = child.localName || child.nodeName.toLowerCase();
      const inline = INLINE.includes(name) ? inlineText(child) : null;
      if (inline === null) {
        text += " ";
        inside.push([child, name]);
        continue;
      }
      text += inline;
      if (!saysOnlyItsText(child)) inside.push([child, name]);
    }
    const own = text.replace(/\s+/g, " ").trim();
    if (own) built.text = own.length > MAX_TEXT ? `${own.slice(0, MAX_TEXT)}…` : own;

    // what the browser did not describe, past the depth asked for
    const undescribed = from.children ? 0 : (from.childNodeCount ?? 0);
    const elements = inside.filter(
      ([child]) => child.nodeType === ELEMENT || child.nodeType === 9 || child.nodeType === 11,
    );
    if (CLOSED.includes(tag)) {
      if (elements.length + undescribed) built.more = elements.length + undescribed;
      return built;
    }
    const children: OutlineNode[] = [];
    let left = undescribed;
    for (const [child, name] of elements) {
      if (nodes >= limit) {
        cut = true;
        left += 1;
        continue;
      }
      children.push(build(child, name));
    }
    if (children.length) built.children = children;
    if (left) {
      built.more = left;
      if (deeper.length < 5) deeper.push(shortSelector(built));
    }
    return built;
  };

  const root = build(node, node.localName || node.nodeName.toLowerCase());
  return { root, nodes, cut, deeper };
}

/** A node as `Accessibility.getFullAXTree` gives it. */
export type AxNode = {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: string };
  name?: { value?: string };
  value?: { value?: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
  childIds?: string[];
  backendDOMNodeId?: number;
};

/** A node in an outline of the accessibility tree. */
export type AxOutlineNode = {
  role: string;
  name?: string;
  value?: string;
  /** the states that are on, such as `focused` or `disabled` */
  states?: string[];
  children?: AxOutlineNode[];
};

const STATES = ["focused", "disabled", "checked", "expanded", "selected", "required", "invalid"];

/**
 * The outline of the accessibility tree under the node of the element with
 * the browser's id `backendNodeId`, or under the tree's root. Nodes that
 * assistive technology ignores are left out, and their children take their
 * place.
 */
export function axOutline(
  all: AxNode[],
  backendNodeId?: number,
  limit = MAX_NODES,
): { roots: AxOutlineNode[]; nodes: number; cut: boolean } {
  const byId = new Map(all.map((node) => [node.nodeId, node]));
  const start = (backendNodeId !== undefined && all.find((n) => n.backendDOMNodeId === backendNodeId)) || all[0];
  let nodes = 0;
  let cut = false;

  const build = (node: AxNode): AxOutlineNode[] => {
    const children = (): AxOutlineNode[] =>
      (node.childIds ?? []).flatMap((id) => {
        const child = byId.get(id);
        return child ? build(child) : [];
      });
    const role = node.role?.value ?? "";
    // text is said by the node that holds it
    if (node.ignored || role === "none" || role === "generic" || role === "InlineTextBox") return children();
    if (nodes >= limit) {
      cut = true;
      return [];
    }
    nodes += 1;
    const built: AxOutlineNode = { role };
    const name = node.name?.value?.trim();
    if (name) built.name = name.length > MAX_TEXT ? `${name.slice(0, MAX_TEXT)}…` : name;
    if (node.value?.value !== undefined && node.value.value !== "") built.value = String(node.value.value);
    const states = (node.properties ?? [])
      .filter((p) => STATES.includes(p.name) && p.value.value !== false && p.value.value !== "false")
      .map((p) => p.name);
    if (states.length) built.states = states;
    // a text node repeats the name of the element that holds it
    const all = children();
    const under = all.filter((child) => !(child.role === "StaticText" && child.name === built.name));
    nodes -= all.length - under.length;
    if (under.length) built.children = under;
    return [built];
  };

  return { roots: start ? build(start) : [], nodes, cut };
}
