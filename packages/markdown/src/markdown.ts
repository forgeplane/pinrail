// Markdown an agent wrote, such as a reply or a question's context,
// rendered for the app's window and the browser extension's side panel.
// Raw HTML is shown as text, and only web and mail links and links to
// files on this machine are kept, so nothing an agent writes runs here.
// What a click on a link does is up to each of them.

import MarkdownIt from "markdown-it";
import { renderDiff } from "./diffView";
import { highlight } from "./highlight";

// a block of code in a language it names is highlighted; markdown-it
// escapes any other
const md = new MarkdownIt({ html: false, linkify: true, highlight: (code, lang) => highlight(code, lang) ?? "" });
const LINK = /^(https?:|mailto:)/i;
// a file on this machine, as agents link to one: a file: address or an
// absolute path, either with a line after it or not
const FILE_LINK = /^(file:\/\/\/|\/(?!\/))/i;
md.validateLink = (url) => LINK.test(url.trim()) || FILE_LINK.test(url.trim());

/** The path a link to a file on this machine names, without its line, or
 *  null for any other link. */
function filePath(href: string): string | null {
  if (!FILE_LINK.test(href)) return null;
  let path = href.replace(/^file:\/\//i, "").replace(/[?#].*$/, "");
  try {
    path = decodeURIComponent(path);
  } catch {
    // a path with a malformed escape, such as %E0, is kept as written
  }
  return path.replace(/:\d+(:\d+)?$/, "");
}

// a link to a file shows the file in its folder, which the thread does on
// a click, and an image of one, which the window cannot load, is a link to it
function fileLinks(markdown: typeof md) {
  const render: NonNullable<(typeof md)["renderer"]["rules"]["image"]> = (tokens, idx, options, _env, self) =>
    self.renderToken(tokens, idx, options);
  const link = markdown.renderer.rules.link_open ?? render;
  markdown.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const path = filePath(String(token.attrGet("href") ?? ""));
    if (path !== null) {
      token.attrSet("href", "#");
      token.attrSet("data-file", path);
      token.attrSet("title", path);
    }
    return link(tokens, idx, options, env, self);
  };
  const image = markdown.renderer.rules.image ?? render;
  markdown.renderer.rules.image = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    const path = filePath(String(token.attrGet("src") ?? ""));
    if (path === null) return image(tokens, idx, options, env, self);
    const attr = markdown.utils.escapeHtml(path);
    return `<a href="#" data-file="${attr}" title="${attr}">${markdown.utils.escapeHtml(token.content)}</a>`;
  };
}

// A work item's key, such as PIN-42, in plain text or alone in inline code
// becomes a link to the item when its prefix is or was a repository's, a review's
// id, such as r_01M95JC1DSDFWZSDR00000004T, a link to the review, and a
// session's id, such as ses_01M9EJEEHF581KQCG000000001, a link to the
// session; in code commands, fenced blocks and links they stay as written.
let prefixes = new Map<string, number>();
let prefixVersion = 0;
const prefixListeners = new Set<() => void>();
const KEY = /\b([A-Z]{2,5})-([1-9][0-9]{0,8})\b|\b(r|ses)_[0-9A-Z]{26}\b/g;
const SOLO_KEY = /^(?:([A-Z]{2,5})-([1-9][0-9]{0,8})|(r|ses)_[0-9A-Z]{26})$/;

type KeyKind = "item" | "review" | "session";

/** What a match of KEY or SOLO_KEY names. */
const kindOf = (match: RegExpMatchArray): KeyKind =>
  match[1] !== undefined ? "item" : match[3] === "ses" ? "session" : "review";

/** The repositories' key prefixes the app knows, for the links to items, and
 *  the `old` ones, each with the highest number it has given. */
export function setItemPrefixes(next: string[], old: Record<string, number> = {}) {
  const map = new Map([...Object.entries(old), ...next.map((p) => [p, Infinity] as const)]);
  if (map.size === prefixes.size && [...map].every(([p, last]) => prefixes.get(p) === last)) return;
  prefixes = map;
  prefixVersion++;
  for (const listen of prefixListeners) listen();
}

/** Calls `listen` when the prefixes change; returns how to stop. */
export function onItemPrefixes(listen: () => void): () => void {
  prefixListeners.add(listen);
  return () => prefixListeners.delete(listen);
}

export const itemPrefixesVersion = () => prefixVersion;

/** Whether a key, such as PIN-42, has a prefix the app knows, and a number
 *  the prefix can have given. */
export function isItemKey(key: string): boolean {
  const [prefix, number] = key.split("-");
  return Number(number) <= (prefixes.get(prefix) ?? 0);
}

// a block of code fenced as diff or patch shows as a diff view
function diffFences(markdown: typeof md) {
  const fence = markdown.renderer.rules.fence!;
  markdown.renderer.rules.fence = (tokens, idx, options, env, self) => {
    const language = tokens[idx].info.trim().split(/\s+/)[0].toLowerCase();
    if (language === "diff" || language === "patch") return renderDiff(tokens[idx].content);
    return fence(tokens, idx, options, env, self);
  };
}
diffFences(md);
fileLinks(md);

type Rules = (typeof md)["core"]["ruler"];
function linkKeys(rules: Rules) {
  rules.push("item_keys", (state) => {
    const keyLink = (id: string, kind: KeyKind) => {
      const open = new state.Token("link_open", "a", 1);
      if (kind === "review") {
        open.attrSet("href", `#/reviews/${id}`);
        open.attrSet("class", "review-ref");
        open.attrSet("data-review", id);
      } else if (kind === "session") {
        // a session's page names its agent too, which the app looks up
        open.attrSet("href", "#");
        open.attrSet("class", "session-ref");
        open.attrSet("data-session", id);
      } else {
        open.attrSet("href", `#/items?open=${id}`);
        open.attrSet("class", "item-ref");
        open.attrSet("data-item", id);
      }
      const text = new state.Token("text", "", 0);
      text.content = id;
      return [open, text, new state.Token("link_close", "a", -1)];
    };

    for (const block of state.tokens) {
      if (block.type !== "inline" || !block.children) continue;
      const out: typeof block.children = [];
      let inLink = 0;
      for (const token of block.children) {
        if (token.type === "link_open") inLink++;
        if (token.type === "link_close") inLink--;
        if (inLink > 0) {
          out.push(token);
          continue;
        }
        if (token.type === "code_inline") {
          const match = SOLO_KEY.exec(token.content.trim());
          const kind = match ? kindOf(match) : "item";
          if (match && (kind !== "item" || isItemKey(match[0]))) {
            out.push(...keyLink(match[0], kind));
          } else {
            out.push(token);
          }
          continue;
        }
        if (token.type !== "text") {
          out.push(token);
          continue;
        }
        let at = 0;
        for (const match of token.content.matchAll(KEY)) {
          const kind = kindOf(match);
          if (kind === "item" && !isItemKey(match[0])) continue;
          const start = match.index ?? 0;
          if (start > at) {
            const before = new state.Token("text", "", 0);
            before.content = token.content.slice(at, start);
            out.push(before);
          }
          out.push(...keyLink(match[0], kind));
          at = start + match[0].length;
        }
        if (at === 0) out.push(token);
        else if (at < token.content.length) {
          const rest = new state.Token("text", "", 0);
          rest.content = token.content.slice(at);
          out.push(rest);
        }
      }
      block.children = out;
    }
  });
}
// A table cell can wrap a path, a URL or slash-separated words after each
// slash, so a table of them fits the width it is shown in. A cell keeps
// other words whole.
const SLASHES = /\/+(?=.)/g;
function tableSlashes(markdown: typeof md) {
  markdown.core.ruler.push("table_slashes", (state) => {
    let inCell = false;
    for (const block of state.tokens) {
      if (block.type === "th_open" || block.type === "td_open") inCell = true;
      if (block.type === "th_close" || block.type === "td_close") inCell = false;
      if (!inCell || block.type !== "inline" || !block.children) continue;
      const out: typeof block.children = [];
      for (const token of block.children) {
        if (token.type === "code_inline") token.meta = { ...token.meta, slashes: true };
        if (token.type !== "text" || !token.content.includes("/")) {
          out.push(token);
          continue;
        }
        for (const [i, part] of token.content.split(/(?<=\/)(?=[^/])/).entries()) {
          if (i > 0) out.push(Object.assign(new state.Token("html_inline", "", 0), { content: "<wbr>" }));
          out.push(Object.assign(new state.Token("text", "", 0), { content: part }));
        }
      }
      block.children = out;
    }
  });
  const code = markdown.renderer.rules.code_inline!;
  markdown.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
    const token = tokens[idx];
    if (!token.meta?.slashes) return code(tokens, idx, options, env, self);
    const text = markdown.utils.escapeHtml(token.content).replace(SLASHES, "$&<wbr>");
    return `<code${self.renderAttrs(token)}>${text}</code>`;
  };
}

linkKeys(md.core.ruler);
tableSlashes(md);

export function renderMarkdown(text: string): string {
  return md.render(text);
}

// a note's Markdown can also name the files it carries, as attachment:NAME
const noteMd = new MarkdownIt({ html: false, linkify: true, highlight: (code, lang) => highlight(code, lang) ?? "" });
const NOTE_LINK = /^(https?:|mailto:|attachment:)/i;
noteMd.validateLink = (url) => NOTE_LINK.test(url.trim()) || FILE_LINK.test(url.trim());
const ATTACHMENT = "attachment:";
// the scheme is matched in any case, as validateLink matches it
const isAttachment = (url: string) => url.slice(0, ATTACHMENT.length).toLowerCase() === ATTACHMENT;
type NoteEnv = { fileUrl: (name: string) => string | null; message?: boolean };
// a name with a malformed escape, such as %E0, is kept as written
const fileName = (url: string) => {
  const name = url.slice(ATTACHMENT.length);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

// an image of the note's own shows from its address, and is left out
// without one
noteMd.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const src = String(token.attrGet("src") ?? "");
  // a message has no images of its own: one it names stays as written
  if ((env as NoteEnv).message) return md.utils.escapeHtml(`![${token.content}](${src})`);
  if (!isAttachment(src)) return self.renderToken(tokens, idx, options);
  const url = (env as NoteEnv).fileUrl(fileName(src));
  if (!url) return "";
  token.attrSet("src", url);
  token.attrSet("data-attachment", fileName(src));
  token.attrSet("alt", token.content);
  return self.renderToken(tokens, idx, options);
};
// a link to one of its files saves it, which the thread does on a click
noteMd.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  const token = tokens[idx];
  const href = String(token.attrGet("href") ?? "");
  if (isAttachment(href)) {
    token.attrSet("href", "#");
    token.attrSet("data-attachment", fileName(href));
  }
  return self.renderToken(tokens, idx, options);
};

// a message starts a new line where its text does
const softbreak = noteMd.renderer.rules.softbreak!;
noteMd.renderer.rules.softbreak = (tokens, idx, options, env, self) =>
  (env as NoteEnv).message ? "<br>\n" : softbreak(tokens, idx, options, env, self);

linkKeys(noteMd.core.ruler);
tableSlashes(noteMd);
diffFences(noteMd);
fileLinks(noteMd);

/** A note's Markdown, with the files it names at the addresses `fileUrl`
 *  gives. */
export function renderNote(text: string, fileUrl: (name: string) => string | null): string {
  return noteMd.render(text, { fileUrl } satisfies NoteEnv);
}

/** A message's Markdown. The person and the agents also write messages as
 *  plain text, so a new line in the text is a new line here. */
export function renderMessage(text: string): string {
  return noteMd.render(text, { fileUrl: () => null, message: true } satisfies NoteEnv);
}

/** One line of Markdown, such as a question: code, emphasis and links, with
 *  no paragraphs, headings or lists. */
export function renderInline(text: string): string {
  return md.renderInline(text);
}

// plain text with its web links, for what an agent reports as text
const textMd = new MarkdownIt("zero", { linkify: true }).enable(["linkify"]);
textMd.validateLink = (url) => LINK.test(url.trim());

/** Text that is not Markdown, escaped, with its web links as links. */
export function renderLinks(text: string): string {
  return textMd.renderInline(text);
}

/** The line as it reads without its marks, for a label or a tooltip. */
export function plainInline(text: string): string {
  return new DOMParser().parseFromString(md.renderInline(text), "text/html").body.textContent ?? text;
}

/** How a text is rendered: Markdown, a note with its files, one line of
 *  Markdown, or plain text with its links. */
export type MarkdownMode = "markdown" | "note" | "message" | "inline" | "links";

/** Renders `text` as `mode` says. `prefixes` is the version of the key
 *  prefixes the rendering is for, from itemPrefixesVersion: a memo of the HTML
 *  depends on it, and renders again when it changes. */
// the HTML of the texts rendered last, by mode, prefixes and text: a
// session opened again shows its contexts, diffs and the agent's replies
// without rendering and highlighting them again. A note that names its
// files has HTML that depends on their addresses, so it is rendered each
// time. The texts kept are bounded by their length, so that a long
// session's replies all fit, which a count would leave out.
const RENDERED_KEPT_CHARS = 4_000_000;
const rendered = new Map<string, string>();
let renderedChars = 0;

export function renderAs(
  mode: MarkdownMode,
  text: string,
  prefixes: number,
  fileUrl: (name: string) => string | null = () => null,
): string {
  if (mode === "note" && text.toLowerCase().includes(ATTACHMENT)) return renderNote(text, fileUrl);
  const key = `${mode}\u0000${prefixes}\u0000${text}`;
  const kept = rendered.get(key);
  if (kept !== undefined) {
    // the most recently used last, so the oldest goes first
    rendered.delete(key);
    rendered.set(key, kept);
    return kept;
  }
  const html = renderFresh(mode, text);
  rendered.set(key, html);
  renderedChars += key.length + html.length;
  while (renderedChars > RENDERED_KEPT_CHARS) {
    const [oldest, oldestHtml] = rendered.entries().next().value!;
    rendered.delete(oldest);
    renderedChars -= oldest.length + oldestHtml.length;
  }
  return html;
}

function renderFresh(mode: MarkdownMode, text: string): string {
  switch (mode) {
    case "note":
      // a note that names none of its files
      return renderNote(text, () => null);
    case "message":
      return renderMessage(text);
    case "inline":
      return renderInline(text);
    case "links":
      return renderLinks(text);
    default:
      return renderMarkdown(text);
  }
}
