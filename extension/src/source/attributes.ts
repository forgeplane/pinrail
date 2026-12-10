// Astro, and the attributes other build plugins add to elements, such as
// data-source and data-inspector-relative-path, data-source-loc, which
// the SolidJS devtools locator adds, and data-qwik-inspector, which Qwik
// adds in development.

import type { Any, Detector } from "./types";

/** A location written as file:line:column, where the file may hold colons. */
function splitLocation(text: string): [string | null, number | null, number | null] {
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(text);
  if (!match) return [text || null, null, null];
  return [match[1] || null, Number(match[2]) || null, Number(match[3]) || null];
}

/** The Qwik component an element belongs to, from the symbol of a handler
 *  in the component, such as Counter_component_div_button_onClick_Z: on
 *  an element written in the same file, around the element or under the
 *  outermost of those. */
function qwikNames(element: Element, file: string | null): string[] {
  const inFile = (e: Element) => e.getAttribute("data-qwik-inspector")?.startsWith(`${file}:`) === true;
  let root = element;
  while (root.parentElement && inFile(root.parentElement)) root = root.parentElement;
  for (const e of [root, ...root.querySelectorAll("[data-qwik-inspector]")]) {
    if (!inFile(e)) continue;
    for (const attribute of e.attributes) {
      if (!attribute.name.startsWith("on")) continue;
      const name = /#(\w+?)_component_/.exec(attribute.value)?.[1];
      if (name) return [name];
    }
  }
  return [];
}

export const attributes: Detector = (element) => {
  const marked = element.closest(
    "[data-astro-source-file], [data-qwik-inspector], [data-inspector-relative-path], [data-source], [data-source-loc], [data-component]",
  );
  if (!marked) return null;
  const astro = marked.getAttribute("data-astro-source-file");
  if (astro) {
    const [line, column] = (marked.getAttribute("data-astro-source-loc") ?? "").split(":").map(Number);
    return { framework: "astro", names: [], file: astro, line: line || null, column: column || null };
  }
  const qwik = marked.getAttribute("data-qwik-inspector");
  if (qwik) {
    const [file, line, column] = splitLocation(qwik);
    return { framework: "qwik", names: qwikNames(marked, file), file, line, column };
  }
  const located = marked.getAttribute("data-source-loc");
  if (located) {
    const [file, line, column] = located.split(":");
    return {
      framework: (globalThis as Any).SolidDevtools$$ ? "solid" : "attribute",
      names: [],
      file: file || null,
      line: Number(line) || null,
      column: Number(column) || null,
    };
  }
  const inspector = marked.getAttribute("data-inspector-relative-path");
  const source = inspector ?? marked.getAttribute("data-source");
  const [file, line, column] = (source ?? "").split(":");
  return {
    framework: "attribute",
    names: [marked.getAttribute("data-component")].filter((n): n is string => !!n),
    file: file || null,
    line: Number(marked.getAttribute("data-inspector-line") ?? line) || null,
    column: Number(column) || null,
  };
};
