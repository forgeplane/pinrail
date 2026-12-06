// The work items and reviews a text names: a work item's key, such as
// PIN-42, whose prefix is a repository's, and a review's id, such as
// r_01M95JC1DSDFWZSDR00000004T. The message box and the thread show each as
// a pill, and the text itself keeps the key or the id.

import { isItemPrefix } from "./markdown";

/** A key or an id the text names. */
export type Ref = { kind: "item" | "review"; token: string };

/** A part of a text: plain text, or a reference. */
export type RefPart = string | Ref;

const TOKEN = /\b([A-Z]{2,5})-[1-9][0-9]{0,8}\b|\br_[0-9A-Z]{26}\b/g;

/** The text cut into plain text and the references in it. A key whose
 *  prefix the app does not know stays plain text. */
export function refParts(text: string): RefPart[] {
  const parts: RefPart[] = [];
  let at = 0;
  for (const match of text.matchAll(TOKEN)) {
    const kind = match[1] === undefined ? "review" : "item";
    if (kind === "item" && !isItemPrefix(match[1])) continue;
    const start = match.index ?? 0;
    if (start > at) parts.push(text.slice(at, start));
    parts.push({ kind, token: match[0] });
    at = start + match[0].length;
  }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

/** The kind of reference `token` is, or null when it is none. */
export function refOf(token: string): Ref | null {
  const parts = refParts(token);
  return parts.length === 1 && typeof parts[0] !== "string" ? parts[0] : null;
}
