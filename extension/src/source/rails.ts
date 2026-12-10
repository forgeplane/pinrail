// Rails, in development: with annotate_rendered_view_with_filenames, on by
// default, Rails puts each template, partial and ViewComponent template
// between comments that name its file, relative to the app:
//
//   <!-- BEGIN app/components/counter_component.html.erb -->
//   <div class="counter">…</div>
//   <!-- END app/components/counter_component.html.erb -->

import { openedAround, type Mark } from "./comments";
import type { Detector } from "./types";

/** The most templates an element's source names. */
const MAX_NAMES = 3;

const BEGIN = /^BEGIN (\S+)$/;
const END = /^END (\S+)$/;

function read(text: string): Mark<null> {
  const end = END.exec(text);
  if (end) return { close: end[1] };
  const begin = BEGIN.exec(text);
  return begin ? { open: begin[1], data: null } : null;
}

/** A template's name: a ViewComponent's class, or the view's path without
 *  its folder and extensions, such as pages/_intro. */
function nameOf(file: string): string {
  const component = /(?:^|\/)app\/components\/(.+?)\.[^/]*$/.exec(file);
  if (component) {
    return component[1]
      .split("/")
      .map((part) => part.replace(/(?:^|_)([a-z0-9])/g, (_, c: string) => c.toUpperCase()))
      .join("::");
  }
  const view = /(?:^|\/)(?:app\/views|templates)\/(.+)$/.exec(file)?.[1] ?? file.split("/").pop() ?? file;
  return view.replace(/\.[^/]*$/, "");
}

/** Whether `outer` comes right before `inner`, with only blank text between. */
function rightBefore(outer: Comment, inner: Comment): boolean {
  for (let s = inner.previousSibling; s; s = s.previousSibling) {
    if (s === outer) return true;
    if (s.nodeType !== Node.TEXT_NODE || s.textContent?.trim()) return false;
  }
  return false;
}

export const rails: Detector = (element) => {
  // a swap, as by HTMX or Turbo, puts the new copy of a partial inside the
  // comments of the old one: the same file opening twice in a row is one
  const around = openedAround(element, read, MAX_NAMES + 1)
    .filter((a, i, all) => !(i > 0 && all[i - 1].name === a.name && rightBefore(a.comment, all[i - 1].comment)))
    .slice(0, MAX_NAMES);
  const nearest = around[0];
  if (!nearest) return null;
  return {
    framework: /(?:^|\/)app\/(?:views|components)\//.test(nearest.name) ? "rails" : "template",
    names: around.map((a) => nameOf(a.name)),
    file: nearest.name,
    line: null,
    column: null,
  };
};
