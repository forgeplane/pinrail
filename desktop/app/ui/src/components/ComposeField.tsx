// The field to write a comment or a note in, drawn as the SDK's
// .pinrail-compose is in plugin views: one line with the text and small
// buttons at its end. Once the text wraps or has a new line, the text takes
// the whole width and the buttons a row under it, with the keys on their
// left. Enter submits (or ⌘Enter, with submitKey), Shift+Enter starts a new
// line, and Esc stops the
// dictation first, then leaves the field.

import { ArrowUp, Mic } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { canDictate, useDictation } from "../lib/dictation";
import { modalOpen, composing } from "../lib/keys";
import { useToast } from "../state/toasts";
import { PillField, type TextBox } from "./PillField";
import { Tooltip } from "./Tooltip";
import { useWindowKey } from "../lib/useWindowKey";

/** The tallest the text grows before it scrolls. */
const MAX = 160;

type SendButton = {
  label: string;
  /** the accessible name, when it says more than the tooltip */
  name?: string;
  keys?: string[];
  disabled?: boolean;
  testId?: string;
};

type Props = {
  value: string;
  onChange: (text: string) => void;
  label: string;
  placeholder: string;
  /** Enter without Shift; without it, Enter starts a new line */
  onSubmit?: () => void;
  /** "mod-enter": ⌘Enter submits and Enter starts a new line */
  submitKey?: "enter" | "mod-enter";
  /** the keys, shown on the left of the buttons once the field is wide */
  keys?: string;
  /** buttons before the one that dictates */
  lead?: ReactNode;
  /** buttons before the send button */
  tools?: ReactNode;
  /** what shows inside the field's frame, above the text, such as the
   *  messages that still wait on the agent */
  above?: ReactNode;
  /** the round arrow button at the end, which does what Enter does */
  send?: SendButton;
  /** Esc, after the dictation is stopped */
  onEscape?: () => void;
  /** keys before the field's own; a key whose default it prevents is
   *  not handled again */
  onKeyDown?: (event: React.KeyboardEvent<HTMLElement>) => void;
  disabled?: boolean;
  /** focus the text when the field appears */
  autoFocus?: boolean;
  className?: string;
  boxRef?: RefObject<HTMLTextAreaElement | null> | RefObject<TextBox | null>;
  /** shows the work items and reviews the text names as pills */
  pills?: boolean;
  /** attributes for the text box, such as a data- attribute to find it by */
  boxProps?: Record<string, string | number>;
};

export function ComposeField({
  value,
  onChange,
  label,
  placeholder,
  onSubmit,
  submitKey = "enter",
  keys,
  lead,
  tools,
  above,
  send,
  onEscape,
  onKeyDown: before,
  disabled = false,
  autoFocus = false,
  className = "",
  boxRef,
  boxProps,
  pills = false,
}: Props) {
  const toast = useToast();
  const own = useRef<HTMLTextAreaElement>(null);
  const ownBox = useRef<TextBox>(null);
  const pillField = useRef<HTMLDivElement>(null);
  // the textarea, or the pill field's element: what is measured
  const box = (pills ? pillField : (boxRef ?? own)) as RefObject<HTMLTextAreaElement | null>;
  const dictation = useDictation(onChange, (message) => toast(message, "danger"));
  const listening = dictation.listening;
  const stopDictation = dictation.stop;
  useWindowKey(
    (event) => {
      if (event.key !== "Escape" || event.isComposing || modalOpen()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      stopDictation();
    },
    { capture: true, enabled: !!listening },
  );

  // wide once the text no longer fits on one line, and narrow again only
  // when it is emptied, so the buttons do not jump back and forth
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!value) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- measured from the field's layout
      if (wide) setWide(false);
    } else if (!wide) {
      el.style.height = "auto";
      const style = getComputedStyle(el);
      const oneLine =
        (parseFloat(style.lineHeight) || 18) + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      if (value.includes("\n") || el.scrollHeight > oneLine * 1.4) {
        setWide(true);
        return;
      }
    }
    // the pill field grows by itself, up to its CSS maximum
    if (pills) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX)}px`;
    el.style.overflowY = el.scrollHeight > MAX ? "auto" : "hidden";
  }, [value, wide, box, pills]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (composing(e)) return;
    before?.(e);
    if (e.defaultPrevented) return;
    const mod = e.metaKey || e.ctrlKey;
    const submits = submitKey === "enter" ? !mod && !e.shiftKey : mod;
    if (e.key === "Enter" && submits && !e.altKey && onSubmit) {
      e.preventDefault();
      if (!send?.disabled) onSubmit();
      return;
    }
    if (e.key === "Escape" && !listening) {
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.blur();
      onEscape?.();
    }
  };

  return (
    <div className={`compose ${wide ? "is-wide" : ""} ${disabled ? "is-disabled" : ""} ${className}`}>
      {above ? <div className="compose-above">{above}</div> : null}
      {pills ? (
        <PillField
          value={value}
          onChange={onChange}
          label={label}
          placeholder={placeholder}
          boxRef={(boxRef as RefObject<TextBox | null> | undefined) ?? ownBox}
          fieldRef={pillField}
          onKeyDown={onKeyDown}
          disabled={disabled}
          autoFocus={autoFocus}
          boxProps={boxProps}
        />
      ) : (
        <textarea
          ref={box}
          rows={1}
          value={value}
          aria-label={label}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={onKeyDown}
          {...boxProps}
        />
      )}
      {keys && !disabled ? <span className="compose-keys truncate">{keys}</span> : null}
      {disabled ? null : (
        <span className="compose-tools">
          {lead}
          {canDictate ? (
            <Tooltip label={listening ? "Stop dictating" : "Dictate"} side="top">
              <button
                type="button"
                className={`compose-icon ${listening ? "is-listening" : ""}`}
                aria-label={listening ? "Stop dictating" : "Dictate"}
                aria-pressed={listening}
                onClick={() => {
                  if (listening) dictation.stop();
                  else dictation.start(value);
                  box.current?.focus();
                }}
              >
                <Mic size={14} />
              </button>
            </Tooltip>
          ) : null}
          {tools}
          {send && onSubmit ? (
            <Tooltip label={send.label} keys={send.keys} side="top">
              <button
                type="button"
                className="compose-icon compose-send"
                aria-label={send.name ?? send.label}
                data-testid={send.testId}
                disabled={send.disabled}
                onClick={onSubmit}
              >
                <ArrowUp size={13} strokeWidth={2.5} />
              </button>
            </Tooltip>
          ) : null}
        </span>
      )}
    </div>
  );
}
