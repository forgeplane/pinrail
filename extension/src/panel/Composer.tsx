// The field to message the agent, drawn as the app's message box: the
// text, and at its end the dictation button and a round send button. Once
// the text wraps or has a new line, it takes the whole width and the
// buttons a row under it. It grows with the text up to a limit, then
// scrolls. Enter sends and Shift+Enter starts a new line.
//
// Each pick shows in the text as a pill, put where the caret was when it
// was picked, so that the person writes about the picks around them.
// Deleting a pill removes its pick. What is typed or pasted stays plain
// text, and the message is that text with each pill as its pick's tag.
// A recording made with the Record button goes in as a pill too, written
// as a placeholder that the send replaces with the recording's tag.
//
// After a pick the page has the keyboard, which a side panel cannot take
// back, so the picker passes on what the person types and the field takes
// it at the caret (see picker/typing.ts). Chrome draws no caret in a panel
// without the keyboard, so the field draws its own meanwhile.

import { pickTag, type PickRef } from "@pinrail/client";
import { pickPillElement } from "@pinrail/thread";
import { ArrowUp, Mic } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { Batched, TypingEvent } from "../shared/messages";
import { draftLabel, type Draft } from "../shared/recording";
import { useMessageBox } from "./batch";
import { pickRef } from "./pills";
import { allowMicrophone, canDictate, listen } from "./speech";

export type ComposerHandle = {
  /** The message: the text, with each pill as its pick's tag. */
  message(): string;
  /** Empties the field, after the message was sent. */
  clear(): void;
  focus(): void;
  /** Starts the message with the pill of a pick sent before, and puts the caret after it. */
  reply(pick: PickRef): void;
};

type Notice = { text: string; action?: { label: string; run: () => void } };

type Props = {
  placeholder: string;
  /** what the box shows above its text, such as the messages that wait for the agent */
  above?: ReactNode;
  /** the picks not sent yet, which show as pills */
  picks: Batched[];
  /** how much to add to each pick's number, for a batch numbered before
   *  the session's own numbers were known */
  shift?: number;
  /** a pill was deleted from the text */
  onRemovePick: (number: number) => void;
  /** the recordings not sent yet, which show as pills */
  recordings: Draft[];
  /** a recording's pill was deleted from the text */
  onRemoveRecording: (id: string) => void;
  /** the text without the pills, as it changes */
  onChange: (text: string) => void;
  onSubmit: () => void;
  /** whether the send button can send */
  canSend: boolean;
  /** shows a message, such as why dictation stopped */
  onNotice: (notice: Notice | null) => void;
  /** the field's name, for a screen reader */
  label?: string;
  /** what the send button does */
  sendLabel?: string;
  /** what Enter does, said under a field of several lines */
  keys?: string;
  /** controls under the field, before the keys, such as a toggle; the
   *  field then always takes the whole width */
  foot?: ReactNode;
};

/** The pill's pick number, if the node is a pill. */
const pillOf = (node: Node) =>
  node instanceof HTMLElement && node.dataset.pill !== undefined ? Number(node.dataset.pill) : null;

/** The tag of a pick sent before, if the node is its pill. */
const refOf = (node: Node) => (node instanceof HTMLElement && node.dataset.ref !== undefined ? node.dataset.ref : null);

/** The draft's id, if the node is a recording's pill. */
const recordingOf = (node: Node) =>
  node instanceof HTMLElement && node.dataset.recording !== undefined ? node.dataset.recording : null;

/** Where a recording's pill stands in the message until the send replaces it with the recording's tag. */
export const draftPlaceholder = (id: string) => `<pinrail-recording draft="${id}"></pinrail-recording>`;

/** A recording's pill, with a red dot where a pick has its number. */
function recordingPill(draft: Draft): HTMLSpanElement {
  const pill = pickPillElement({
    number: 0,
    label: draftLabel(draft),
    selector: `Recorded on ${draft.page.title || draft.page.url}. It is sent with the message.`,
    recording: true,
  });
  pill.dataset.recording = draft.id;
  // a dot without a number; the character keeps the pill on the text's baseline
  pill.querySelector("i")!.textContent = "\u200b";
  pill.setAttribute("aria-label", `Recording: ${draftLabel(draft)}`);
  return pill;
}

/** Types `text` at the collapsed `range`, and moves the range after it. */
function insertAt(range: Range, text: string) {
  const at = range.startContainer;
  if (at.nodeType === Node.TEXT_NODE) {
    (at as Text).insertData(range.startOffset, text);
    range.setStart(at, range.startOffset + text.length);
  } else {
    const node = document.createTextNode(text);
    range.insertNode(node);
    range.setStart(node, text.length);
  }
  range.collapse(true);
}

/** Deletes the character or the pill before the collapsed `range`. */
/**
 * Deletes the pill before the caret together with the space after it, when
 * the caret is right after that space, and answers whether it did. The space
 * alone would be deleted without anything changing on screen.
 */
function deletePillWithSpace(range: Range): boolean {
  const at = range.startContainer;
  if (!range.collapsed || at.nodeType !== Node.TEXT_NODE || range.startOffset !== 1) return false;
  const text = at as Text;
  const pill = text.previousSibling;
  if (text.data[0] !== " " || !(pill instanceof HTMLElement) || !pill.classList.contains("pick-pill")) return false;
  text.deleteData(0, 1);
  pill.remove();
  range.setStart(text, 0);
  range.collapse(true);
  return true;
}

function deleteBefore(range: Range) {
  const at = range.startContainer;
  if (at.nodeType === Node.TEXT_NODE && range.startOffset > 0) {
    const text = at as Text;
    const offset = range.startOffset;
    // a character outside the basic plane is two code units
    const width = /[\uDC00-\uDFFF]/.test(text.data[offset - 1]) && offset > 1 ? 2 : 1;
    if (deletePillWithSpace(range)) return;
    // the range is live: it moves back with the deleted character
    text.deleteData(offset - width, width);
    range.setStart(text, offset - width);
    range.collapse(true);
    return;
  }
  let before: Node | null = at.nodeType === Node.TEXT_NODE ? at.previousSibling : at.childNodes[range.startOffset - 1];
  // an emptied text node before the caret is skipped
  while (before?.nodeType === Node.TEXT_NODE && !(before as Text).data) before = before.previousSibling;
  if (!before) return;
  if (before.nodeType === Node.TEXT_NODE) {
    const text = before as Text;
    range.setStart(text, text.length);
    range.collapse(true);
    deleteBefore(range);
  } else before.parentNode?.removeChild(before);
}

/** The field's content as text, with each pill written by `pill`. */
function serialize(node: Node, pill: (number: number) => string, recording: (id: string) => string = () => ""): string {
  let out = "";
  node.childNodes.forEach((child) => {
    const number = pillOf(child);
    const draft = recordingOf(child);
    const ref = refOf(child);
    if (ref !== null) out += ref;
    else if (number !== null) out += pill(number);
    else if (draft !== null) out += recording(draft);
    else if (child.nodeType === Node.TEXT_NODE) out += (child as Text).data;
    else if (child.nodeName === "BR") out += "\n";
    else {
      // a line the browser wrapped in a block of its own
      if (child.nodeName === "DIV" && out && !out.endsWith("\n")) out += "\n";
      out += serialize(child, pill, recording);
    }
  });
  return out;
}

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  {
    placeholder,
    above,
    picks,
    shift = 0,
    onRemovePick,
    recordings,
    onRemoveRecording,
    onChange,
    onSubmit,
    canSend,
    onNotice,
    label = "Message to the agent",
    sendLabel = "Send the message",
    keys = "Enter to send · Shift+Enter for a new line",
    foot,
  },
  ref,
) {
  useMessageBox();
  const field = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState(true);
  const [grown, setGrown] = useState(false);
  const wide = grown || foot !== undefined;
  /** how much the field holds, which its height follows */
  const [size, setSize] = useState(0);
  const [listening, setListening] = useState(false);
  const stopListening = useRef<(() => void) | null>(null);
  /** where the caret was last in the field, where the next pill goes */
  const caret = useRef<Range | null>(null);
  /** the picks whose pills the field shows, by number */
  const shown = useRef(new Set<number>());
  /** where the field draws its caret, while it takes the keys typed in the page */
  const [drawn, setDrawn] = useState<{ x: number; y: number; height: number } | null>(null);
  const typingFromPage = useRef(false);
  /** whether the field has shown its first picks, which are not new */
  const started = useRef(false);
  /** the recordings whose pills the field shows, by id */
  const shownRecordings = useRef(new Set<string>());
  const latest = useRef({ picks, shift, onRemovePick, onRemoveRecording, onChange, onSubmit, canSend });
  latest.current = { picks, shift, onRemovePick, onRemoveRecording, onChange, onSubmit, canSend };

  const pillsIn = () =>
    new Set([...field.current!.querySelectorAll<HTMLElement>("[data-pill]")].map((pill) => Number(pill.dataset.pill)));
  const recordingsIn = () =>
    new Set(
      [...field.current!.querySelectorAll<HTMLElement>("[data-recording]")].map((pill) => pill.dataset.recording!),
    );
  /** how many pills of either kind the field holds */
  const pillCount = () => pillsIn().size + recordingsIn().size;

  const changed = () => {
    const el = field.current!;
    const text = serialize(el, () => "").trim();
    // a pill the person deleted takes its pick with it
    const present = pillsIn();
    for (const number of [...shown.current]) {
      if (present.has(number)) continue;
      shown.current.delete(number);
      latest.current.onRemovePick(number);
    }
    const recorded = recordingsIn();
    for (const id of [...shownRecordings.current]) {
      if (recorded.has(id)) continue;
      shownRecordings.current.delete(id);
      latest.current.onRemoveRecording(id);
    }
    setEmpty(!text && present.size + recorded.size === 0);
    setSize(text.length + present.size + recorded.size);
    latest.current.onChange(text);
  };

  // the caret, kept while the field has it, so that a pick made in the page
  // goes where the person was writing
  useEffect(() => {
    const keep = () => {
      const selection = getSelection();
      if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0);
      if (field.current?.contains(range.startContainer)) caret.current = range.cloneRange();
    };
    document.addEventListener("selectionchange", keep);
    return () => document.removeEventListener("selectionchange", keep);
  }, []);

  // the keys the picker passes on from the page of this window
  useEffect(() => {
    let windowId: number | undefined;
    void chrome.windows.getCurrent().then((current) => (windowId = current.id));
    const listen = (event: TypingEvent, sender: chrome.runtime.MessageSender, reply: (open: boolean) => void) => {
      if (sender.id !== chrome.runtime.id || sender.tab === undefined || sender.tab.windowId !== windowId) return;
      if (event.type === "typing-to") {
        reply(true);
        typingFromPage.current = true;
        drawCaret();
      } else if (event.type === "typed") typeAtCaret(event.key);
      else if (event.type === "typing-ended") stopDrawing();
    };
    // with the keyboard, the panel has Chrome's own caret
    const stopDrawing = () => {
      typingFromPage.current = false;
      setDrawn(null);
    };
    const redraw = () => drawCaret();
    // the box changes size as the text wraps, as it empties after a send
    // and as a queued message shows above the field
    const resized = new ResizeObserver(redraw);
    resized.observe(field.current!);
    if (field.current!.parentElement) resized.observe(field.current!.parentElement);
    chrome.runtime.onMessage.addListener(listen);
    window.addEventListener("focus", stopDrawing);
    window.addEventListener("resize", redraw);
    field.current!.addEventListener("scroll", redraw);
    return () => {
      resized.disconnect();
      chrome.runtime.onMessage.removeListener(listen);
      window.removeEventListener("focus", stopDrawing);
      window.removeEventListener("resize", redraw);
    };
    // typeAtCaret reads the field and the props through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Draws the caret where the next key goes, while the page passes them on. */
  const drawCaret = () => {
    const el = field.current;
    if (!typingFromPage.current || !el || document.hasFocus()) return setDrawn(null);
    const at = caret.current && el.contains(caret.current.startContainer) ? caret.current : null;
    const line = parseFloat(getComputedStyle(el).lineHeight) || 20;
    const box = el.getBoundingClientRect();
    let rect = at?.getClientRects()[0];
    if (!rect && at) {
      // a caret between elements has no box of its own: a moment's empty
      // character gives it one
      const probe = document.createTextNode("\u200b");
      const range = at.cloneRange();
      range.insertNode(probe);
      rect = range.getClientRects()[0] ?? probe.parentElement?.getBoundingClientRect();
      probe.remove();
    }
    const x = rect ? rect.left : box.left + parseFloat(getComputedStyle(el).paddingLeft);
    const y = rect ? rect.top + (rect.height - line) / 2 : box.top + parseFloat(getComputedStyle(el).paddingTop);
    // hidden while scrolled out of the field
    if (y + line <= box.top || y >= box.bottom) return setDrawn(null);
    setDrawn({ x, y, height: line });
  };

  /** Types a key passed on from the page at the caret, or at the end. */
  const typeAtCaret = (key: Extract<TypingEvent, { type: "typed" }>["key"]) => {
    const el = field.current!;
    if ("edit" in key && key.edit === "Enter") {
      if (latest.current.canSend) latest.current.onSubmit();
      return;
    }
    let range: Range;
    if (caret.current && el.contains(caret.current.startContainer)) range = caret.current.cloneRange();
    else {
      range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
    }
    if ("text" in key || key.edit === "Shift+Enter") insertAt(range, "text" in key ? key.text : "\n");
    else deleteBefore(range);
    caret.current = range;
    el.focus();
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range.cloneRange());
    changed();
    drawCaret();
  };

  // a new pick goes in as a pill; a pick no longer in the batch goes out.
  // After a pick the field takes the focus, with the caret after the pill,
  // so that the person writes about it without clicking the field first.
  useEffect(() => {
    const el = field.current!;
    const wanted = new Map(picks.map((b) => [b.number, b]));
    for (const pill of el.querySelectorAll<HTMLElement>("[data-pill]")) {
      if (!wanted.has(Number(pill.dataset.pill))) pill.remove();
    }
    for (const number of [...shown.current]) if (!wanted.has(number)) shown.current.delete(number);
    let added = false;
    for (const { number, pick } of picks) {
      if (shown.current.has(number)) continue;
      shown.current.add(number);
      added = true;
      const pill = pickPillElement(pickRef(number + shift, pick));
      // the pill keeps the batch's number, which removing it goes by
      pill.dataset.pill = String(number);
      insertPill(pill);
    }
    if (added) focusAfterPill();
    started.current = true;
    drawCaret();
    const text = serialize(el, () => "").trim();
    setEmpty(!text && pillCount() === 0);
    setSize(text.length + pillCount());
    // the helpers read the field through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picks]);

  // the pills show their numbers in the session, which a shift moves
  useEffect(() => {
    for (const pill of field.current!.querySelectorAll<HTMLElement>("[data-pill]")) {
      const number = Number(pill.dataset.pill) + shift;
      pill.querySelector("i")!.textContent = String(number);
      pill.setAttribute("aria-label", pill.getAttribute("aria-label")!.replace(/^Pick \d+:/, `Pick ${number}:`));
    }
  }, [shift]);

  // a new recording goes in as a pill, as a pick does
  useEffect(() => {
    const el = field.current!;
    const wanted = new Set(recordings.map((draft) => draft.id));
    for (const pill of el.querySelectorAll<HTMLElement>("[data-recording]")) {
      if (!wanted.has(pill.dataset.recording!)) pill.remove();
    }
    for (const id of [...shownRecordings.current]) if (!wanted.has(id)) shownRecordings.current.delete(id);
    let added = false;
    for (const draft of recordings) {
      if (shownRecordings.current.has(draft.id)) continue;
      shownRecordings.current.add(draft.id);
      added = true;
      insertPill(recordingPill(draft));
    }
    if (added) focusAfterPill();
    const text = serialize(el, () => "").trim();
    setEmpty(!text && pillCount() === 0);
    setSize(text.length + pillCount());
    // the helpers read the field through refs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordings]);

  /** Puts a pill at the caret, or at the end, with a space on each side. */
  const insertPill = (pill: HTMLElement) => {
    const el = field.current!;
    const range = caret.current && el.contains(caret.current.startContainer) ? caret.current : document.createRange();
    if (range !== caret.current) {
      range.selectNodeContents(el);
      range.collapse(false);
    }
    // a space on each side, unless one is there already
    const at = range.startContainer;
    const before =
      at.nodeType === Node.TEXT_NODE
        ? (at as Text).data.slice(0, range.startOffset)
        : (at.childNodes[range.startOffset - 1]?.textContent ?? "");
    const nodes: Node[] = [];
    if (before && !/\s$/.test(before)) nodes.push(document.createTextNode(" "));
    nodes.push(pill);
    const after = document.createTextNode(" ");
    nodes.push(after);
    for (const node of nodes.reverse()) range.insertNode(node);
    const next = document.createRange();
    next.setStart(after, 1);
    next.collapse(true);
    caret.current = next;
  };

  /** Gives the field the focus with the caret after the new pill, so that the person writes about it. */
  const focusAfterPill = () => {
    const el = field.current!;
    if (started.current || document.activeElement === el) {
      el.focus();
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(caret.current!.cloneRange());
    }
  };

  // wide once the text no longer fits on one line, and narrow again only
  // when it is emptied, so the buttons do not jump back and forth
  useLayoutEffect(() => {
    const el = field.current!;
    if (empty) setGrown(false);
    else if (!grown && el.scrollHeight > parseFloat(getComputedStyle(el).lineHeight) * 1.6) setGrown(true);
  }, [empty, grown, size]);

  useImperativeHandle(ref, () => ({
    message() {
      const refs = new Map(
        latest.current.picks.map((b) => [b.number, pickRef(b.number + latest.current.shift, b.pick)]),
      );
      return serialize(
        field.current!,
        (number) => {
          const ref = refs.get(number);
          return ref ? pickTag(ref) : "";
        },
        draftPlaceholder,
      ).trim();
    },
    clear() {
      field.current!.replaceChildren();
      shown.current.clear();
      shownRecordings.current.clear();
      caret.current = null;
      setEmpty(true);
      latest.current.onChange("");
    },
    focus: () => field.current?.focus(),
    reply(pick: PickRef) {
      const el = field.current!;
      // a pick sent before: its tag goes into the message as it is, and
      // deleting its pill leaves the picks not sent yet alone
      const pill = pickPillElement(pick);
      delete pill.dataset.pill;
      pill.dataset.ref = pickTag(pick);
      const space = document.createTextNode(" ");
      el.prepend(pill, space);
      el.focus();
      const range = document.createRange();
      range.setStartAfter(space);
      range.collapse(true);
      getSelection()?.removeAllRanges();
      getSelection()?.addRange(range);
      caret.current = range.cloneRange();
      changed();
    },
  }));

  /** Puts a text node at the caret, or at the end, for dictation to fill. */
  const dictationNode = () => {
    const el = field.current!;
    const node = document.createTextNode("");
    const range = caret.current && el.contains(caret.current.startContainer) ? caret.current : null;
    if (range) {
      range.deleteContents();
      range.insertNode(node);
    } else el.append(node);
    // a space after a word that is there already
    const prev = node.previousSibling?.textContent ?? "";
    return { node, space: prev.length > 0 && !/\s$/.test(prev) };
  };

  const dictate = () => {
    if (stopListening.current) return stopListening.current();
    onNotice(null);
    const { node, space } = dictationNode();
    setListening(true);
    stopListening.current = listen(
      (said) => {
        node.data = (space ? " " : "") + said.trimStart();
        changed();
      },
      (why) => {
        stopListening.current = null;
        setListening(false);
        if (why && "microphone" in why)
          onNotice({
            text: "Chrome has not let Pinrail use the microphone.",
            action: { label: "Allow the microphone", run: allowMicrophone },
          });
        else if (why) onNotice({ text: why.message });
      },
    );
    field.current?.focus();
  };

  return (
    <div className={`compose ${wide ? "is-wide" : ""}`}>
      {above}
      <div
        ref={field}
        className="compose-field"
        role="textbox"
        aria-multiline
        aria-label={label}
        aria-placeholder={placeholder}
        data-placeholder={placeholder}
        data-empty={empty || undefined}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        onInput={changed}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          const selection = getSelection();
          if (event.key === "Backspace" && selection?.rangeCount && !event.altKey && !event.metaKey && !event.ctrlKey) {
            const range = selection.getRangeAt(0).cloneRange();
            if (deletePillWithSpace(range)) {
              event.preventDefault();
              selection.removeAllRanges();
              selection.addRange(range);
              changed();
            }
          } else if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (canSend) onSubmit();
          } else if (event.key === "Escape" && stopListening.current) {
            event.preventDefault();
            stopListening.current();
          }
        }}
      />
      {drawn ? (
        <span className="compose-caret" aria-hidden style={{ left: drawn.x, top: drawn.y, height: drawn.height }} />
      ) : null}
      {foot}
      {wide ? <span className="compose-keys">{keys}</span> : null}
      <span className="compose-tools">
        {canDictate ? (
          <button
            type="button"
            className={`compose-icon ${listening ? "is-listening" : ""}`}
            aria-label={listening ? "Stop dictating" : "Dictate"}
            title={listening ? "Stop dictating" : "Dictate"}
            aria-pressed={listening}
            onClick={dictate}
          >
            <Mic size={15} />
          </button>
        ) : null}
        <button
          type="button"
          className="compose-icon compose-send"
          aria-label={sendLabel}
          title={`${sendLabel} (Enter)`}
          disabled={!canSend}
          onClick={onSubmit}
        >
          <ArrowUp size={15} strokeWidth={2.5} />
        </button>
      </span>
    </div>
  );
});
