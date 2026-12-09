// Astro, and the attributes other build plugins add to elements, such as
// data-source and data-inspector-relative-path.

import type { Detector } from "./types";

export const attributes: Detector = (element) => {
  const marked = element.closest(
    "[data-astro-source-file], [data-inspector-relative-path], [data-source], [data-component]",
  );
  if (!marked) return null;
  const astro = marked.getAttribute("data-astro-source-file");
  if (astro) {
    const [line, column] = (marked.getAttribute("data-astro-source-loc") ?? "").split(":").map(Number);
    return { framework: "astro", names: [], file: astro, line: line || null, column: column || null };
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
