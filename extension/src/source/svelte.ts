// Svelte, in development: the location it records on each element.

import type { Any, Detector } from "./types";

export const svelte: Detector = (element) => {
  for (let e: Element | null = element; e; e = e.parentElement) {
    const loc = (e as unknown as Any).__svelte_meta?.loc as Any | undefined;
    if (loc?.file)
      return { framework: "svelte", names: [], file: loc.file, line: loc.line ?? null, column: loc.column ?? null };
  }
  return null;
};
