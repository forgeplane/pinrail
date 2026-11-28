// The field to message the agent, drawn as the app's message box: the
// text, and at its end the dictation button and a round send button. Once
// the text wraps or has a new line, it takes the whole width and the
// buttons a row under it. It grows with the text up to a limit, then
// scrolls. Enter sends and Shift+Enter starts a new line.
//
// The field is editable rich text rather than a text area, so that picks
// can sit in it as pills; what is typed or pasted stays plain text.

import { ArrowUp, Mic } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { allowMicrophone, canDictate, listen } from "./speech";

export type ComposerHandle = {
  /** Empties the field, after the message was sent. */
  clear(): void;
  focus(): void;
};

type Notice = { text: string; action?: { label: string; run: () => void } };

type Props = {
  placeholder: string;
  /** the text, as it changes */
  onChange: (text: string) => void;
  onSubmit: () => void;
  /** whether the send button can send */
  canSend: boolean;
  /** shows a message, such as why dictation stopped */
  onNotice: (notice: Notice | null) => void;
};

/** The field's content as text, with its line breaks. */
function serialize(node: Node): string {
  let out = "";
  node.childNodes.forEach((child) => {
    if (child.nodeType === Node.TEXT_NODE) out += (child as Text).data;
    else if (child.nodeName === "BR") out += "\n";
    else {
      // a line the browser wrapped in a block of its own
      if (child.nodeName === "DIV" && out && !out.endsWith("\n")) out += "\n";
      out += serialize(child);
    }
  });
  return out;
}

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  { placeholder, onChange, onSubmit, canSend, onNotice },
  ref,
) {
  const field = useRef<HTMLDivElement>(null);
  const [empty, setEmpty] = useState(true);
  const [wide, setWide] = useState(false);
  const [listening, setListening] = useState(false);
  const stopListening = useRef<(() => void) | null>(null);
  /** where the caret was last in the field, where dictation writes */
  const caret = useRef<Range | null>(null);

  const changed = () => {
    const text = serialize(field.current!).trim();
    setEmpty(!text);
    onChange(text);
  };

  // the caret, kept while the field has it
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

  // wide once the text no longer fits on one line, and narrow again only
  // when it is emptied, so the buttons do not jump back and forth
  useLayoutEffect(() => {
    const el = field.current!;
    if (empty) setWide(false);
    else if (!wide && el.scrollHeight > parseFloat(getComputedStyle(el).lineHeight) * 1.6) setWide(true);
  });

  useImperativeHandle(ref, () => ({
    clear() {
      field.current!.replaceChildren();
      caret.current = null;
      setEmpty(true);
      onChange("");
    },
    focus: () => field.current?.focus(),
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
      <div
        ref={field}
        className="compose-field"
        role="textbox"
        aria-multiline
        aria-label="Message to the agent"
        aria-placeholder={placeholder}
        data-placeholder={placeholder}
        data-empty={empty || undefined}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        onInput={changed}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            if (canSend) onSubmit();
          } else if (event.key === "Escape" && stopListening.current) {
            event.preventDefault();
            stopListening.current();
          }
        }}
      />
      {wide ? <span className="compose-keys">Enter to send · Shift+Enter for a new line</span> : null}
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
          aria-label="Send the message"
          title="Send the message (Enter)"
          disabled={!canSend}
          onClick={onSubmit}
        >
          <ArrowUp size={15} strokeWidth={2.5} />
        </button>
      </span>
    </div>
  );
});
