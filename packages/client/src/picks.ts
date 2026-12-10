// Picks in a message: an element the person picked in the browser, written
// into the message where they put it, as
//
//   <pinrail-pick n="1" label="figure" tab="12" url="http://localhost:5173/">main > section.hero > figure.illo</pinrail-pick>
//
// with the page it was picked on, and the tab when that tab is shared. A
// recording the person made with the Record button is written as
//
//   <pinrail-recording n="2" label="12 steps · 40 s" tab="12" url="…">pinrail browser recording 2</pinrail-recording>
//
// with the command that prints it as its body.
// The agent reads the selector in the sentence, and the browser extension
// and the app show the tag as a pill with its number and label.

/** A pick as a message names it: with the page it was picked on, and its
 *  tab when the tab is shared with the session. */
export type PickRef = {
  number: number;
  label: string;
  selector: string;
  url?: string;
  tab?: number;
  /** a recording, whose `selector` is the command that prints it */
  recording?: true;
};

const escapeBody = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const escapeAttribute = (text: string) => escapeBody(text).replace(/"/g, "&quot;");
const unescape = (text: string) =>
  text
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** The tag of a pick, to write into a message. */
export function pickTag({ number, label, selector, url, tab }: PickRef): string {
  const tabAttribute = tab === undefined ? "" : ` tab="${tab}"`;
  const urlAttribute = url === undefined ? "" : ` url="${escapeAttribute(url)}"`;
  return `<pinrail-pick n="${number}" label="${escapeAttribute(label)}"${tabAttribute}${urlAttribute}>${escapeBody(selector)}</pinrail-pick>`;
}

/** The tag of a recording, to write into a message. */
export function recordingTag({ number, label, url, tab }: Omit<PickRef, "selector" | "recording">): string {
  const tabAttribute = tab === undefined ? "" : ` tab="${tab}"`;
  const urlAttribute = url === undefined ? "" : ` url="${escapeAttribute(url)}"`;
  return `<pinrail-recording n="${number}" label="${escapeAttribute(label)}"${tabAttribute}${urlAttribute}>pinrail browser recording ${number}</pinrail-recording>`;
}

const TAG =
  /<pinrail-(pick|recording) n="(\d+)" label="([^"]*)"((?: [a-z]+="[^"]*")*)>([^<]*)<\/pinrail-(?:pick|recording)>/g;
const ATTRIBUTE = / ([a-z]+)="([^"]*)"/g;

/** A message as its text and the picks in it, in order. */
export function splitPicks(text: string): (string | PickRef)[] {
  const parts: (string | PickRef)[] = [];
  let at = 0;
  for (const match of text.matchAll(TAG)) {
    if (match.index > at) parts.push(text.slice(at, match.index));
    const ref: PickRef = { number: Number(match[2]), label: unescape(match[3]), selector: unescape(match[5]) };
    if (match[1] === "recording") ref.recording = true;
    for (const [, name, value] of match[4].matchAll(ATTRIBUTE)) {
      if (name === "url") ref.url = unescape(value);
      if (name === "tab" && /^\d+$/.test(value)) ref.tab = Number(value);
    }
    parts.push(ref);
    at = match.index + match[0].length;
  }
  if (at < text.length || parts.length === 0) parts.push(text.slice(at));
  return parts;
}
