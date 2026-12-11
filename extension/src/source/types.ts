// What the source lookup finds, and how each framework's detector looks.

/** Where a page element comes from. */
export type Source = {
  /** react, preact, vue, svelte, angular, qwik, solid, lit, custom element,
   *  phoenix, rails, template, livewire, astro or attribute */
  framework: string;
  /** the components around the element, nearest first */
  names: string[];
  file: string | null;
  line: number | null;
  column: number | null;
  /** where the nearest component is used, when the framework records it */
  caller?: { file: string; line: number | null };
  /** the URL of the module the line and column are in, when that is the
   *  code a dev server compiled rather than the file; the lookup maps the
   *  position through the module's source map and removes this */
  module?: string;
};

/** Result of looking up an element and its framework source in the page. */
export type SourceLookup =
  { ok: true; matches: number; component: Source | null } | { ok: false; error: "invalid" | "not_found" };

/** A framework's detector: the source of an element when the framework
 *  rendered it, or null. */
export type Detector = (element: Element) => Source | null;

/** Where source.js installs the lookup in the page, as Symbol.for(SOURCE_KEY). */
export const SOURCE_KEY = "pinrail.lookupSource";

/** Where source.js installs detectFramework in the page, as Symbol.for(FRAMEWORK_KEY). */
export const FRAMEWORK_KEY = "pinrail.detectFramework";

/** Where source.js installs what the debugger reads an element's source
 *  with, as Symbol.for(DEBUGGER_KEY): elementFor and componentFunction. */
export const DEBUGGER_KEY = "pinrail.sourceForDebugger";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = Record<string, any>;
