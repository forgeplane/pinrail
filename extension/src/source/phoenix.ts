// Phoenix and LiveView, in development: with debug_heex_annotations on,
// LiveView puts each component and template between HTML comments that
// name it and the file and line that define it, and puts the place where
// a component is used in a comment before it:
//
//   <!-- @caller lib/app_web/live/user_live.ex:31 (app) -->
//   <!-- <AppWeb.CoreComponents.button> lib/app_web/components/core_components.ex:123 (app) -->
//   <button>…</button>
//   <!-- </AppWeb.CoreComponents.button> -->

import { openedAround, type Mark } from "./comments";
import type { Detector, Source } from "./types";

/** The most components an element's source names. */
const MAX_NAMES = 3;

const OPEN = /^<([\w.!?]+)> (\S+):(\d+)(?: \(\S+\))?$/;
const CLOSE = /^<\/([\w.!?]+)>$/;
const CALLER = /^@caller (\S+):(\d+)(?: \(\S+\))?$/;

function read(text: string): Mark<{ file: string; line: number }> {
  const close = CLOSE.exec(text);
  if (close) return { close: close[1] };
  const open = OPEN.exec(text);
  return open ? { open: open[1], data: { file: open[2], line: Number(open[3]) } } : null;
}

/** The comment before `node` among its siblings, past blank text, or null. */
function commentBefore(node: Node): Comment | null {
  for (let s = node.previousSibling; s; s = s.previousSibling) {
    if (s.nodeType === Node.COMMENT_NODE) return s as Comment;
    if (s.nodeType !== Node.TEXT_NODE || s.textContent?.trim()) return null;
  }
  return null;
}

export const phoenix: Detector = (element) => {
  const around = openedAround(element, read, MAX_NAMES);
  const nearest = around[0];
  if (!nearest) return null;
  const source: Source = {
    framework: "phoenix",
    names: around.map((a) => a.name),
    file: nearest.data.file,
    line: nearest.data.line,
    column: null,
  };
  const caller = CALLER.exec(commentBefore(nearest.comment)?.textContent?.trim() ?? "");
  if (caller) source.caller = { file: caller[1], line: Number(caller[2]) };
  return source;
};
