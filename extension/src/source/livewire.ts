// Laravel Livewire: the root element of each component carries its id as
// wire:id, and its name as wire:name and, inside the JSON of wire:snapshot,
// as memo.name. Livewire records no file or line.

import type { Detector } from "./types";

/** The most components an element's source names. */
const MAX_NAMES = 3;

/** A component's name, from its root element. */
function nameOf(root: Element): string | null {
  const named = root.getAttribute("wire:name");
  if (named) return named;
  try {
    return JSON.parse(root.getAttribute("wire:snapshot") ?? "")?.memo?.name ?? null;
  } catch {
    return null;
  }
}

export const livewire: Detector = (element) => {
  const names: string[] = [];
  for (
    let e = element.closest("[wire\\:id]");
    e && names.length < MAX_NAMES;
    e = e.parentElement?.closest("[wire\\:id]") ?? null
  ) {
    const name = nameOf(e);
    if (name) names.push(name);
  }
  if (!names.length) return null;
  return { framework: "livewire", names, file: null, line: null, column: null };
};
