// Picks in a message: an element the person picked in the browser, written
// into the message where they put it, as
//
//   <pinrail-pick n="1" label="figure">main > section.hero > figure.illo</pinrail-pick>
//
// The agent reads the selector in the sentence, and the browser extension
// and the app show the tag as a pill with its number and label.

/** A pick as a message names it. */
export type PickRef = { number: number; label: string; selector: string };

const escapeBody = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const escapeAttribute = (text: string) => escapeBody(text).replace(/"/g, "&quot;");
const unescape = (text: string) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** The tag of a pick, to write into a message. */
export function pickTag({ number, label, selector }: PickRef): string {
  return `<pinrail-pick n="${number}" label="${escapeAttribute(label)}">${escapeBody(selector)}</pinrail-pick>`;
}

const TAG = /<pinrail-pick n="(\d+)" label="([^"]*)">([^<]*)<\/pinrail-pick>/g;

/** A message as its text and the picks in it, in order. */
export function splitPicks(text: string): (string | PickRef)[] {
  const parts: (string | PickRef)[] = [];
  let at = 0;
  for (const match of text.matchAll(TAG)) {
    if (match.index > at) parts.push(text.slice(at, match.index));
    parts.push({ number: Number(match[1]), label: unescape(match[2]), selector: unescape(match[3]) });
    at = match.index + match[0].length;
  }
  if (at < text.length || parts.length === 0) parts.push(text.slice(at));
  return parts;
}
