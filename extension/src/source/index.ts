// The source of an element: the component it belongs to and the file and
// line that create it, as a framework's development build records them on
// the page. The picker and the worker cannot read these from an isolated
// world, so the worker injects this lookup into the page's own world, as
// source.js (page.ts). It reads and never writes.
//
// Each framework has a detector of its own; the first that knows the
// element answers.

import { angular } from "./angular";
import { attributes } from "./attributes";
import { customElementsSource } from "./customElements";
import { livewire } from "./livewire";
import { phoenix } from "./phoenix";
import { preact } from "./preact";
import { rails } from "./rails";
import { originalPosition, sourceMapOf } from "./sourceMap";
import { react } from "./react";
import { svelte } from "./svelte";
import type { Detector, SourceLookup } from "./types";
import { vue } from "./vue";

export type { Source, SourceLookup } from "./types";

/** The detectors, in the order they are asked: the frameworks that draw
 *  elements from JavaScript first, which can be islands in a page a server
 *  rendered, then the comments and attributes server templates and builds
 *  add. */
const DETECTORS: Detector[] = [
  react,
  preact,
  vue,
  svelte,
  angular,
  phoenix,
  rails,
  livewire,
  attributes,
  customElementsSource,
];

/** Finds the element `selector` names (shadow roots joined with `>>>`) and
 *  reads its framework source, or reports whether the selector was invalid
 *  or matched nothing. */
export function lookupSource(selector: string): SourceLookup {
  const parts = selector.split(">>>").map((part) => part.trim());
  if (!parts.length || parts.some((part) => !part)) return { ok: false, error: "invalid" };
  let root: ParentNode = document;
  let element: Element | null = null;
  let matches = 0;
  for (const part of parts) {
    let found: NodeListOf<Element>;
    try {
      found = root.querySelectorAll(part);
    } catch {
      return { ok: false, error: "invalid" };
    }
    matches = found.length;
    element = found[0] ?? null;
    if (!element) return { ok: false, error: "not_found" };
    root = element.shadowRoot ?? element;
  }
  if (!element) return { ok: false, error: "not_found" };
  for (const detect of DETECTORS) {
    const component = detect(element);
    if (component) return { ok: true, matches, component };
  }
  return { ok: true, matches, component: null };
}

/** Convenience wrapper returning only the component source, or null. */
export function readSource(selector: string) {
  const found = lookupSource(selector);
  return found.ok ? found.component : null;
}

/** lookupSource, with a position in a module a dev server compiled mapped
 *  back to the source file through the module's source map. Without a map,
 *  the position stays the module's. */
export async function lookupSourceMapped(selector: string): Promise<SourceLookup> {
  const found = lookupSource(selector);
  const source = found.ok ? found.component : null;
  if (!source?.module) return found;
  const { module, ...mapped } = source;
  const map = await sourceMapOf(module);
  const position = map && source.line ? originalPosition(map, source.line, source.column ?? 1) : null;
  if (position) {
    mapped.line = position.line;
    mapped.column = position.column;
  }
  return { ...found, component: mapped } as SourceLookup;
}

/** The frameworks a page can be named for; a custom element, a data-source
 *  attribute or another server's template comments name none. */
export const FRAMEWORKS = [
  "react",
  "preact",
  "vue",
  "svelte",
  "angular",
  "qwik",
  "solid",
  "lit",
  "astro",
  "phoenix",
  "rails",
  "livewire",
];

/** The most elements the page's framework is looked for on. */
const SAMPLE = 400;

/** The framework that the page is a development build of, as the source
 *  lookup would name it for its elements, or null: the first that a
 *  detector knows among elements spread over the page. */
export function detectFramework(): string | null {
  const elements = document.body?.querySelectorAll("*") ?? [];
  const step = Math.max(1, Math.ceil(elements.length / SAMPLE));
  for (let i = 0; i < elements.length; i += step) {
    for (const detect of DETECTORS) {
      const framework = detect(elements[i])?.framework;
      if (framework && FRAMEWORKS.includes(framework)) return framework;
    }
  }
  return null;
}
