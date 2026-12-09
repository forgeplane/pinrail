// Phoenix and LiveView, in development: with debug_heex_annotations on,
// LiveView puts each component and template between HTML comments that
// name it and the file and line that define it, and puts the place where
// a component is used in a comment before it:
//
//   <!-- @caller lib/app_web/live/user_live.ex:31 (app) -->
//   <!-- <AppWeb.CoreComponents.button> lib/app_web/components/core_components.ex:123 (app) -->
//   <button>…</button>
//   <!-- </AppWeb.CoreComponents.button> -->

import type { Detector, Source } from "./types";

/** The most components an element's source names. */
const MAX_NAMES = 3;

const OPEN = /^<([\w.!?]+)> (\S+):(\d+)(?: \(\S+\))?$/;
const CLOSE = /^<\/([\w.!?]+)>$/;
const CALLER = /^@caller (\S+):(\d+)(?: \(\S+\))?$/;

type Opened = { name: string; file: string; line: number; comment: Comment };

/** The comment before `node` among its siblings, past blank text, or null. */
function commentBefore(node: Node): Comment | null {
  for (let s = node.previousSibling; s; s = s.previousSibling) {
    if (s.nodeType === Node.COMMENT_NODE) return s as Comment;
    if (s.nodeType !== Node.TEXT_NODE || s.textContent?.trim()) return null;
  }
  return null;
}

export const phoenix: Detector = (element) => {
  // the comments before the element, nearest first, at its level and each
  // level above it: a component around it opened there and has not closed
  // before it, while one that closed before it opened before that
  const around: Opened[] = [];
  const closed = new Map<string, number>();
  for (let node: Node | null = element; node && around.length < MAX_NAMES; node = node.parentNode) {
    for (let s = node.previousSibling; s && around.length < MAX_NAMES; s = s.previousSibling) {
      if (s.nodeType !== Node.COMMENT_NODE) continue;
      const text = s.textContent?.trim() ?? "";
      const close = CLOSE.exec(text);
      if (close) {
        closed.set(close[1], (closed.get(close[1]) ?? 0) + 1);
        continue;
      }
      const open = OPEN.exec(text);
      if (!open) continue;
      const ended = closed.get(open[1]) ?? 0;
      if (ended > 0) closed.set(open[1], ended - 1);
      else around.push({ name: open[1], file: open[2], line: Number(open[3]), comment: s as Comment });
    }
  }
  const nearest = around[0];
  if (!nearest) return null;
  const source: Source = {
    framework: "phoenix",
    names: around.map((a) => a.name),
    file: nearest.file,
    line: nearest.line,
    column: null,
  };
  const caller = CALLER.exec(commentBefore(nearest.comment)?.textContent?.trim() ?? "");
  if (caller) source.caller = { file: caller[1], line: Number(caller[2]) };
  return source;
};
