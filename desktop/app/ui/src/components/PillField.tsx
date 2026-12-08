// A text field that shows the work items and reviews its text names as
// pills. Its value stays plain text, with each pill as its key or id, so
// drafts, the recalled messages and what the agent receives are text. A
// pill is one piece of the text: Backspace deletes it whole, and the arrow
// keys step over it. A key or an id typed or pasted becomes a pill once a
// space or a line follows it. A pill keeps a space between it and a word
// beside it, so its key or id stays a word of its own in the text.

import { useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { createPortal } from "react-dom";
import { refOf, refParts, type Ref } from "../lib/refText";
import { useItemPrefixes } from "../lib/markdown";
import { RefPillBody } from "./RefPill";

/** What the pickers and the recalled messages need of a text field: a
 *  textarea has it, and so does a pill field. */
export type TextBox = {
  readonly value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  setSelectionRange(start: number, end: number): void;
  focus(): void;
  blur(): void;
  getBoundingClientRect(): DOMRect;
  addEventListener<K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
  ): void;
  removeEventListener<K extends keyof HTMLElementEventMap>(
    type: K,
    listener: (event: HTMLElementEventMap[K]) => void,
  ): void;
};

/** A character with no width, beside a pill that starts or ends a line:
 *  an engine draws the caret only in text, and macOS's WebKit hides it
 *  between a pill and the field's edge. */
const ANCHOR = "\u200b";

/** A text node's data as the text has it. */
const plain = (data: string) => data.replace(/\u00a0/g, " ").replaceAll(ANCHOR, "");

const tokenOf = (node: Node) => (node instanceof HTMLElement ? (node.dataset.token ?? null) : null);

/** The text of one of a node's children. A break counts as a line, but
 *  not the one that ends the field, which only lets its last line show. */
function childText(child: Node, last: boolean): string {
  const token = tokenOf(child);
  if (token !== null) return token;
  // the browser types a space next to a pill as a no-break space, and the
  // anchors beside a pill are no text
  if (child.nodeType === Node.TEXT_NODE) return plain((child as Text).data);
  if (child.nodeName === "BR") return last ? "" : "\n";
  // a line the browser wrapped in a block of its own
  return (child.nodeName === "DIV" ? "\n" : "") + textOf(child);
}

/** The text a node holds, such as a pill field, with each pill as its
 *  token. */
export function textOf(node: Node): string {
  const children = [...node.childNodes];
  return children.map((child, i) => childText(child, i === children.length - 1)).join("");
}

/** How many characters of the text come before `offset` in `container`. */
function offsetOf(root: Node, container: Node, offset: number): number {
  const range = document.createRange();
  range.selectNodeContents(root);
  range.setEnd(container, offset);
  return textOf(range.cloneContents()).length;
}

/** Where the text's character `at` is: in a text node, or between the
 *  field's children. */
function placeOf(root: HTMLElement, at: number): { node: Node; offset: number } {
  let left = at;
  const children = [...root.childNodes];
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const length = childText(child, i === children.length - 1).length;
    if (left <= length) {
      if (child.nodeType === Node.TEXT_NODE) return { node: child, offset: dataOffset((child as Text).data, left) };
      // at a pill's end, in the text after it, where the caret shows
      if (left === length && length > 0 && children[i + 1]?.nodeType === Node.TEXT_NODE) {
        left = 0;
        continue;
      }
      // inside a pill, or at its end: after it
      return { node: root, offset: left === 0 ? i : i + 1 };
    }
    left -= length;
  }
  return { node: root, offset: children.length };
}

/** Where character `at` of a text node's text is in its data, which may
 *  hold anchors. */
function dataOffset(data: string, at: number): number {
  let seen = 0;
  for (let i = 0; i < data.length; i++) {
    if (seen === at) return i;
    if (data[i] !== ANCHOR) seen++;
  }
  return data.length;
}

/** The characters of a text as a person sees them, such as an emoji with
 *  its modifiers. */
const graphemes = (text: string): string[] =>
  [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((s) => s.segment);

/** Whether a character is part of a word, which a key or an id next to
 *  it would run into. */
const isWord = (character: string | undefined) => character !== undefined && /\w/.test(character);

/** A pill's element, which the field holds; its icon and label are drawn
 *  into it by React. */
function pillElement(ref: Ref): HTMLSpanElement {
  const pill = document.createElement("span");
  pill.className = "pill ref-pill";
  pill.contentEditable = "false";
  pill.dataset.token = ref.token;
  return pill;
}

type Props = {
  value: string;
  onChange: (text: string) => void;
  label: string;
  placeholder: string;
  boxRef: RefObject<TextBox | null>;
  /** the field's element, for its size */
  fieldRef?: RefObject<HTMLDivElement | null>;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  className?: string;
  /** attributes for the field, such as a data- attribute to find it by */
  boxProps?: Record<string, string | number>;
};

export function PillField({
  value,
  onChange,
  label,
  placeholder,
  boxRef,
  fieldRef,
  onKeyDown,
  autoFocus,
  disabled,
  className = "",
  boxProps,
}: Props) {
  const own = useRef<HTMLDivElement>(null);
  const field = fieldRef ?? own;
  // the text the field shows, which a change from outside replaces
  const shown = useRef<string | null>(null);
  // the pill the first Backspace or Delete selected, which the next deletes
  const armed = useRef<HTMLElement | null>(null);
  // whether an input method is composing text, which the field leaves alone
  const composing = useRef(false);
  const [pills, setPills] = useState<{ el: HTMLElement; ref: Ref }[]>([]);
  const prefixes = useItemPrefixes();

  const caret = (): number => {
    const el = field.current!;
    const selection = getSelection();
    if (!selection?.rangeCount) return textOf(el).length;
    const range = selection.getRangeAt(0);
    if (!el.contains(range.startContainer)) return textOf(el).length;
    return offsetOf(el, range.startContainer, range.startOffset);
  };
  const caretEnd = (): number => {
    const el = field.current!;
    const selection = getSelection();
    if (!selection?.rangeCount) return textOf(el).length;
    const range = selection.getRangeAt(0);
    if (!el.contains(range.endContainer)) return textOf(el).length;
    return offsetOf(el, range.endContainer, range.endOffset);
  };
  const select = (start: number, end: number) => {
    const el = field.current!;
    const from = placeOf(el, start);
    const to = placeOf(el, end);
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    const selection = getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  };

  /** Shows `text`, its references as pills. */
  const draw = (text: string) => {
    const el = field.current!;
    // each line break a <br>, which every engine keeps as typed
    const nodes = refParts(text).flatMap((part): Node[] => {
      if (typeof part !== "string") return [pillElement(part)];
      return part
        .split("\n")
        .flatMap((line, i) => [
          ...(i ? [document.createElement("br")] : []),
          ...(line ? [document.createTextNode(line)] : []),
        ]);
    });
    // a line that ends the text shows only with a break after it
    if (text.endsWith("\n")) nodes.push(document.createElement("br"));
    // text on each side of every pill, for the caret to stand in
    const anchored: Node[] = [];
    nodes.forEach((node, i) => {
      const pill = tokenOf(node) !== null;
      if (pill && anchored.at(-1)?.nodeType !== Node.TEXT_NODE) anchored.push(document.createTextNode(ANCHOR));
      anchored.push(node);
      if (pill && nodes[i + 1]?.nodeType !== Node.TEXT_NODE) anchored.push(document.createTextNode(ANCHOR));
    });
    armed.current = null;
    el.replaceChildren(...anchored);
    shown.current = text;
    setPills(
      [...el.querySelectorAll<HTMLElement>("[data-token]")].map((pill) => ({
        el: pill,
        ref: refOf(pill.dataset.token!)!,
      })),
    );
  };

  // a value set from outside, such as a picked key, a recalled message or
  // a cleared box, replaces what the field shows
  useLayoutEffect(() => {
    if (value === shown.current) return;
    const focused = document.activeElement === field.current;
    const at = focused ? caret() : null;
    draw(value);
    if (at !== null) select(Math.min(at, value.length), Math.min(at, value.length));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- draws what the value says
  }, [value]);

  // keys of a repository the app learns of later become pills then
  useLayoutEffect(() => {
    if (shown.current === null) return;
    const focused = document.activeElement === field.current;
    const at = focused ? caret() : null;
    draw(shown.current);
    if (at !== null) select(at, at);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- draws again for new prefixes
  }, [prefixes]);

  useLayoutEffect(() => {
    if (autoFocus) field.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on the field's first showing only
  }, []);

  /** Where each pill starts and ends in the text. */
  const pillSpans = (): [number, number, HTMLElement][] => {
    const spans: [number, number, HTMLElement][] = [];
    let at = 0;
    const children = [...field.current!.childNodes];
    children.forEach((child, i) => {
      const length = childText(child, i === children.length - 1).length;
      if (tokenOf(child) !== null) spans.push([at, at + length, child as HTMLElement]);
      at += length;
    });
    return spans;
  };

  /** Puts `text` in place of the selection, as typing it would. A word
   *  that would touch a pill gets a space between them. */
  const insert = (text: string) => {
    const current = shown.current ?? "";
    const start = caret();
    const end = caretEnd();
    const spans = pillSpans();
    const before = spans.some(([, to]) => to === start) && isWord(text[0]) ? " " : "";
    const after = spans.some(([from]) => from === end) && isWord(text.at(-1)) ? " " : "";
    const next = current.slice(0, start) + before + text + after + current.slice(end);
    const at = start + before.length + text.length;
    draw(next);
    select(at, at);
    onChange(next);
  };

  /** Lets go of the pill that Backspace or Delete selected. */
  const letGo = () => {
    armed.current?.classList.remove("is-selected");
    armed.current = null;
  };

  /** Backspace (`forward` false) or Delete: the first press next to a pill
   *  selects it and the second deletes it whole; elsewhere a press deletes
   *  one character. The space between a pill and a word is the pill's: a
   *  press on it selects the pill, and the next deletes both, and a press
   *  from the pill's side deletes the word's nearest character. The field
   *  does it itself while it holds a pill, since engines disagree on where
   *  the caret goes around one. Returns whether it did. */
  const erase = (forward: boolean): boolean => {
    const el = field.current!;
    if (!el.querySelector("[data-token]")) return false;
    const start = caret();
    if (start !== caretEnd()) return false;
    const current = shown.current ?? "";
    const spans = pillSpans();
    // the pill at the caret, or across the space that parts it from a word
    const pill = spans.find(([from, to]) =>
      forward
        ? from === start || (from === start + 1 && current[start] === " " && isWord(current[start - 1]))
        : to === start || (to === start - 1 && current[to] === " " && isWord(current[start])),
    );
    let from: number;
    let to: number;
    if (pill && armed.current !== pill[2]) {
      letGo();
      pill[2].classList.add("is-selected");
      armed.current = pill[2];
      return true;
    }
    if (pill) {
      from = Math.min(pill[0], start);
      to = Math.max(pill[1], start);
    } else if (forward) {
      // past the space that parts a pill from a word, which stays
      const parting = spans.some(([, end]) => end === start) && current[start] === " " && isWord(current[start + 1]);
      from = parting ? start + 1 : start;
      if (from >= current.length) return true;
      to = from + graphemes(current.slice(from))[0].length;
    } else {
      const parting =
        spans.some(([begin]) => begin === start) && current[start - 1] === " " && isWord(current[start - 2]);
      to = parting ? start - 1 : start;
      if (to === 0) return true;
      from = to - graphemes(current.slice(0, to)).at(-1)!.length;
    }
    const head = current.slice(0, from);
    const tail = current.slice(to);
    // a space takes the place of what parted a pill from a word
    const parted =
      (spans.some(([, end]) => end === from) && isWord(tail[0])) ||
      (spans.some(([begin]) => begin === to) && isWord(head.at(-1)));
    const next = head + (parted ? " " : "") + tail;
    const at = from + (parted && !forward ? 1 : 0);
    draw(next);
    select(at, at);
    onChange(next);
    return true;
  };

  // the field as the pickers see it
  useLayoutEffect(() => {
    const el = field.current!;
    boxRef.current = {
      get value() {
        return textOf(el);
      },
      get selectionStart() {
        return caret();
      },
      get selectionEnd() {
        return caretEnd();
      },
      setSelectionRange: select,
      focus: () => el.focus(),
      blur: () => el.blur(),
      getBoundingClientRect: () => el.getBoundingClientRect(),
      addEventListener: (type, listener) => el.addEventListener(type, listener as EventListener),
      removeEventListener: (type, listener) => el.removeEventListener(type, listener as EventListener),
    };
    return () => {
      boxRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one box for the field's life
  }, [boxRef]);

  /** Takes the anchors out of the text nodes that now hold text, which the
   *  caret can stand in: macOS draws a caret before an anchor at a line's
   *  end over the letter before it. The caret keeps its place. */
  const dropAnchors = () => {
    const el = field.current!;
    const selection = getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    for (const child of el.childNodes) {
      if (child.nodeType !== Node.TEXT_NODE) continue;
      const node = child as Text;
      if (!node.data.includes(ANCHOR) || node.data === ANCHOR) continue;
      const caretHere = range?.collapsed && range.startContainer === node;
      const before = caretHere ? node.data.slice(0, range.startOffset).split(ANCHOR).length - 1 : 0;
      const at = caretHere ? range.startOffset - before : 0;
      node.replaceData(0, node.length, node.data.replaceAll(ANCHOR, ""));
      if (caretHere) {
        const next = document.createRange();
        next.setStart(node, at);
        next.collapse(true);
        selection!.removeAllRanges();
        selection!.addRange(next);
      }
    }
  };

  /** Puts a space between each pill and a word typed against it, so the
   *  pill's key or id stays a word of its own. The caret keeps its place
   *  after the letter typed. Returns whether it added one. */
  const spacePills = (): boolean => {
    let added = false;
    for (const pill of field.current!.querySelectorAll("[data-token]")) {
      const before = pill.previousSibling;
      const after = pill.nextSibling;
      if (before instanceof Text && isWord(before.data.at(-1))) {
        before.appendData(" ");
        added = true;
      }
      if (after instanceof Text && isWord(after.data[0])) {
        after.insertData(0, " ");
        added = true;
      }
    }
    return added;
  };

  const onInput = (event: React.FormEvent<HTMLDivElement>) => {
    const el = field.current!;
    dropAnchors();
    if (!composing.current) spacePills();
    const text = textOf(el);
    const native = event.nativeEvent as InputEvent;
    // a key or an id typed whole, then a space or a line, or pasted
    const ended =
      native.inputType === "insertFromPaste" ||
      native.inputType === "insertFromDrop" ||
      native.inputType === "insertParagraph" ||
      native.inputType === "insertLineBreak" ||
      /^\s$/.test(native.data ?? "");
    const pillCount = el.querySelectorAll("[data-token]").length;
    const refCount = refParts(text).filter((p) => typeof p !== "string").length;
    if (ended && refCount !== pillCount) {
      const at = caret();
      draw(text);
      select(at, at);
    } else {
      shown.current = text;
      // a field emptied by deleting keeps no stray break
      if (!text && el.childNodes.length) el.replaceChildren();
    }
    onChange(text);
  };

  return (
    <>
      <div
        ref={field}
        role="textbox"
        aria-multiline="true"
        aria-label={label}
        aria-disabled={disabled || undefined}
        aria-placeholder={placeholder}
        data-placeholder={placeholder}
        contentEditable={disabled ? "false" : "plaintext-only"}
        suppressContentEditableWarning
        spellCheck
        tabIndex={disabled ? -1 : 0}
        // spaces and lines as typed, as in a textarea, whatever the styles
        style={{ whiteSpace: "pre-wrap" }}
        className={`pill-field ${value ? "" : "is-empty"} ${className}`}
        onInput={onInput}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented || event.nativeEvent.isComposing) return;
          // a new line is a line of the text, not a block of the browser's;
          // with ⌘ or Ctrl, Enter is a shortcut, as in a textarea
          if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) {
            event.preventDefault();
            insert("\n");
          }
          const bare = !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey;
          const erasing = bare && (event.key === "Backspace" || event.key === "Delete");
          if (!erasing) letGo();
          if (erasing && erase(event.key === "Delete")) event.preventDefault();
        }}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          if (!spacePills()) return;
          const text = textOf(field.current!);
          shown.current = text;
          onChange(text);
        }}
        onMouseDown={letGo}
        onBlur={letGo}
        onPaste={(event) => {
          // files are for the box's own paste; text goes in as plain text
          if (event.clipboardData.files.length) return;
          event.preventDefault();
          insert(event.clipboardData.getData("text/plain"));
        }}
        {...boxProps}
      />
      {pills.map(({ el, ref }, i) => createPortal(<RefPillBody of={ref} />, el, `${ref.token}-${i}`))}
    </>
  );
}
