// The work items a person can name while writing a comment or a
// description: typed `#` opens them, and the text after it narrows them.
// The query and the insertion also serve the review picker, which `@` opens.

import type { WorkItem } from "../api/types";
import { fuzzyMatch, type Match } from "./fuzzy";

/** An item offered, with where its key and title matched. */
export type Offer = { item: WorkItem; keyHits: number[]; titleHits: number[] };

/** The most items the picker lists. */
export const OFFERED = 50;

/** The query being typed after a `trigger`, such as `#`, that starts a
 *  word, before the cursor, with where its trigger is; null when the cursor
 *  is not in one. With `spaces`, the query goes on past single spaces, so
 *  that it can hold several words; two spaces or a new line end it. */
export function pickerQuery(
  text: string,
  cursor: number,
  trigger = "#",
  { spaces = false }: { spaces?: boolean } = {},
): { at: number; query: string } | null {
  const before = text.slice(0, cursor);
  const t = trigger.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const word = `[^\\s${t}]`;
  const query = spaces ? `((?:${word}+ )*${word}*)` : `(${word}*)`;
  const match = before.match(new RegExp(`(?:^|\\s)${t}${query}$`));
  if (!match) return null;
  return { at: cursor - match[1].length - 1, query: match[1] };
}

/** What a match earns for an item of `repo`, and costs for one done or
 *  cancelled: enough to order close matches, too little to lift a poor
 *  one over a close one. */
const MINE = 15;
const CLOSED = 25;
/** What the key typed whole, or its number, earns: it comes first. */
const WHOLE = 1000;

/** Where the words match an item, in its key and title read as one text,
 *  and how well; null when a word does not match. A word with a digit or a
 *  hyphen reads the key too, so that a number typed goes on into the
 *  title; any other word reads the title alone, or every key's prefix
 *  would match its first letters. */
function matchItem(words: string[], item: WorkItem): Match | null {
  const text = `${item.key} ${item.title}`;
  const title = item.key.length + 1;
  let score = 0;
  const marked = new Set<number>();
  for (const word of words) {
    const keyToo = /[\d-]/.test(word);
    const found = keyToo ? fuzzyMatch(word, text) : fuzzyMatch(word, item.title);
    if (!found) return null;
    score += found.score;
    for (const i of found.indices) marked.add(keyToo ? i : i + title);
  }
  return { score, indices: [...marked].sort((a, b) => a - b) };
}

/** The items whose key and title match each word of `query`. The one whose
 *  key or number is typed whole comes first, then the rest by how well they
 *  match, the items of `repo` and those still to do helped a little, and
 *  the newest first among equals. */
export function offers(items: WorkItem[], query: string, repo: string | null): Offer[] {
  const found: (Offer & { score: number })[] = [];
  const typed = query.trim().toLowerCase();
  const words = query.split(/\s+/).filter(Boolean);
  for (const item of items) {
    const match = matchItem(words, item);
    if (!match) continue;
    const whole = !!typed && (item.key.toLowerCase() === typed || String(item.number) === typed);
    const closed = item.status === "done" || item.status === "cancelled";
    const score = match.score + (whole ? WHOLE : 0) + (item.repo === repo ? MINE : 0) - (closed ? CLOSED : 0);
    const title = item.key.length + 1;
    found.push({
      item,
      keyHits: match.indices.filter((i) => i < item.key.length),
      titleHits: match.indices.filter((i) => i >= title).map((i) => i - title),
      score,
    });
  }
  found.sort((a, b) => b.score - a.score || b.item.updated_at.localeCompare(a.item.updated_at));
  return found.slice(0, OFFERED).map(({ item, keyHits, titleHits }) => ({ item, keyHits, titleHits }));
}

/** The text with the trigger and query at `at` replaced by `key`, and where the
 *  cursor goes after it. */
export function insertKey(text: string, at: number, cursor: number, key: string): { text: string; cursor: number } {
  const after = text.slice(cursor);
  const space = after.length && /^\s/.test(after) ? "" : " ";
  const inserted = key + space;
  return { text: text.slice(0, at) + inserted + after, cursor: at + inserted.length };
}
