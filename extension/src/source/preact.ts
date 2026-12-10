// Preact, in development: the element a render starts in keeps the tree of
// virtual nodes as `__k`, each node keeps its element as `__e`, its parent
// as `__` and its children as `__k`, and the JSX development transform
// records where each node is written as `__source`:
//
//   { type: "button", __e: <button>, __source: { fileName, lineNumber, columnNumber } }

import type { Any, Detector, Source } from "./types";

/** The most components an element's source names. */
const MAX_NAMES = 3;
/** The most nodes searched for the element, so that a huge page stays quick. */
const MAX_NODES = 20_000;

const isNode = (v: unknown): v is Any => typeof v === "object" && v !== null && "type" in v && "__k" in v;

/** The node whose element is `element`, in the tree that starts at `root`. */
function nodeOf(root: Any, element: Element): Any | null {
  const queue: Any[] = [root];
  for (let seen = 0; queue.length && seen < MAX_NODES; seen++) {
    const node = queue.shift()!;
    if (node.__e === element) return node;
    const children = node.__k;
    for (const child of Array.isArray(children) ? children : [children]) if (isNode(child)) queue.push(child);
  }
  return null;
}

export const preact: Detector = (element) => {
  let node: Any | null = null;
  for (let e: Element | null = element; e && !node; e = e.parentElement) {
    const root = (e as unknown as Any).__k;
    if (isNode(root)) node = nodeOf(root, element);
  }
  if (!node) return null;
  const names: string[] = [];
  let nearest: Any | null = null;
  for (let v: Any | null = node.__; v && names.length < MAX_NAMES; v = v.__) {
    // the node a render starts from, which has no parent, is a Fragment
    if (typeof v.type !== "function" || !v.__) continue;
    const name = v.type.displayName || v.type.name;
    if (!name) continue;
    nearest ??= v;
    names.push(name);
  }
  const at = node.__source as Any | undefined;
  const source: Source = {
    framework: "preact",
    names,
    file: at?.fileName ?? null,
    line: at?.lineNumber ?? null,
    column: at?.columnNumber ?? null,
  };
  const used = nearest?.__source as Any | undefined;
  if (used?.fileName) source.caller = { file: used.fileName, line: used.lineNumber ?? null };
  return source;
};
