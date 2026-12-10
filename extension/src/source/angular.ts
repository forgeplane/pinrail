// Angular, in development: `ng serve` exposes the debugging API as
// `window.ng`, which gives the component an element belongs to, and each
// component's definition records its class, file and line as debugInfo:
//
//   ng.getOwningComponent(button).constructor.ɵcmp.debugInfo
//   → { className: "Counter", filePath: "src/app/counter.ts", lineNumber: 8 }

import type { Any, Detector } from "./types";

/** The most components an element's source names. */
const MAX_NAMES = 3;

type Debug = { className?: string; filePath?: string; lineNumber?: number };

export const angular: Detector = (element) => {
  const ng = (globalThis as Any).ng as Any | undefined;
  if (typeof ng?.getOwningComponent !== "function") return null;
  // a component's host element is that component's own
  let component: Any | null = ng.getComponent?.(element) ?? ng.getOwningComponent(element);
  const found: Debug[] = [];
  const names: string[] = [];
  while (component && names.length < MAX_NAMES) {
    const type = component.constructor as Any | undefined;
    const debug: Debug = type?.ɵcmp?.debugInfo ?? {};
    // a build names a class _Counter, which debugInfo names Counter
    names.push(debug.className ?? String(type?.name ?? "").replace(/^_/, ""));
    found.push(debug);
    const host = ng.getHostElement?.(component);
    component = host ? ng.getOwningComponent(host) : null;
  }
  if (!names.length) return null;
  const nearest = found[0];
  return {
    framework: "angular",
    names: names.filter(Boolean),
    file: nearest.filePath ?? null,
    line: nearest.lineNumber ?? null,
    column: null,
  };
};
