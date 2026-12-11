// React: the fiber the element is drawn from, the components above it, and
// the file and line React 18 records, or the stack React 19 keeps.

import type { Any, Detector, Source } from "./types";

const named = (type: Any | undefined): string | null => {
  if (!type) return null;
  if (typeof type === "function") return (type as Any).displayName || (type as Any).name || null;
  if (typeof type === "object") return named(type.render) || named(type.type) || type.displayName || null;
  return null;
};

/** The file and line of a URL in a stack frame, the dev server's path. */
const located = (url: string) => {
  const m = /(https?:\/\/[^\s)]+?):(\d+):(\d+)/.exec(url);
  if (!m) return null;
  const path = new URL(m[1]).pathname.replace(/^\/@fs/, "");
  return { file: decodeURIComponent(path), line: Number(m[2]), column: Number(m[3]), module: m[1] };
};

export const react: Detector = (element) => {
  const own = element as unknown as Any;
  const fiberKey = Object.keys(own).find((k) => k.startsWith("__reactFiber$"));
  if (!fiberKey) return null;
  const fiber = own[fiberKey] as Any;
  const names: string[] = [];
  for (let f: Any | null = fiber; f && names.length < 3; f = f.return) {
    const name = typeof f.type === "string" ? null : named(f.type);
    if (name && !names.includes(name)) names.push(name);
  }
  let where: { file: string; line: number; column: number | null; module?: string } | null = null;
  // React 18 and earlier
  for (let f: Any | null = fiber; f && !where; f = f.return) {
    const s = f._debugSource as Any | undefined;
    if (s?.fileName) where = { file: s.fileName, line: s.lineNumber, column: s.columnNumber ?? null };
  }
  // React 19: the stack where the element was created
  for (let f: Any | null = fiber; f && !where; f = f.return) {
    const stack = (f._debugStack as Error | undefined)?.stack;
    if (!stack) continue;
    for (const frame of stack.split("\n").slice(1)) {
      if (/node_modules|\/@vite\/|react-jsx|react-dom|\.vite\/deps/.test(frame)) continue;
      where = located(frame);
      if (where) break;
    }
  }
  if (!names.length && !where) return null;
  const source: Source = {
    framework: "react",
    names,
    file: where?.file ?? null,
    line: where?.line ?? null,
    column: where?.column ?? null,
  };
  // React 19's stack points into the module the dev server compiled
  if (where?.module) source.module = where.module;
  return source;
};
