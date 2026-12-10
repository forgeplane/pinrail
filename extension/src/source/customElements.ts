// Custom elements, Lit's among them: a component is a custom element, and an
// element inside a shadow root belongs to the root's host. The class the
// page defined the element with names it. Lit records no file or line.

import type { Any, Detector } from "./types";

/** The most components an element's source names. */
const MAX_NAMES = 3;

/** The class a custom element was defined with, or null for other elements. */
function definedAs(element: Element): string | null {
  if (!element.localName.includes("-")) return null;
  return customElements.get(element.localName)?.name || null;
}

export const customElementsSource: Detector = (element) => {
  const names: string[] = [];
  let nearest: Element | null = null;
  for (let e: Element | null = element; e && names.length < MAX_NAMES;) {
    const name = definedAs(e);
    if (name) {
      nearest ??= e;
      names.push(name);
    }
    const root = e.getRootNode();
    e = e.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
  }
  if (!nearest) return null;
  // a Lit element keeps its render root, and Lit says its version on the page
  const lit = (globalThis as Any).litElementVersions && "renderRoot" in nearest;
  return { framework: lit ? "lit" : "custom element", names, file: null, line: null, column: null };
};
