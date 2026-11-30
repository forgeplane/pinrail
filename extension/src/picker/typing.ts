// After a pick, the keys the person types go to the side panel's message
// box. Chrome gives the keyboard to the page with the click of the pick,
// and a side panel cannot take it back, so the picker passes the keys on:
// the text, Backspace and Enter, and what is pasted. Shortcuts and the
// other keys stay the page's. Passing them on ends with a click in the
// page, Escape, or once the page's window loses the keyboard, as when the
// person clicks into the side panel.

import type { TypingEvent } from "../shared/messages";

type Typed = Extract<TypingEvent, { type: "typed" }>["key"];

/** What a key types or edits in the message box, if it goes there. */
export function typedBy(event: KeyboardEvent): Typed | null {
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === "Backspace") return { edit: "Backspace" };
  if (event.key === "Enter") return { edit: event.shiftKey ? "Shift+Enter" : "Enter" };
  // a printable key is named by the one character it types
  return [...event.key].length === 1 ? { text: event.key } : null;
}

let stopTyping: (() => void) | null = null;

/** Ends passing the keys on, if they are. */
export function endTyping() {
  stopTyping?.();
}

/**
 * Passes the keys typed in `views`, the windows of the document picked in
 * and of its same-origin frames, to the message box, if the side panel of
 * the page's window shows one.
 */
export async function typeIntoPanel(views: Window[]) {
  endTyping();
  const send = (event: TypingEvent) => chrome.runtime.sendMessage(event) as Promise<unknown>;
  let open = false;
  try {
    open = (await send({ type: "typing-to" })) === true;
  } catch {
    // nobody answered: no side panel, or the extension was reloaded
  }
  if (!open) return;

  const typed = (key: Typed) => void send({ type: "typed", key }).catch(() => end());
  const key = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return end();
    if (event.key === "Escape") return end();
    const key = typedBy(event);
    if (!key) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    typed(key);
  };
  const paste = (event: ClipboardEvent) => {
    const text = event.clipboardData?.getData("text/plain");
    if (!text) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    typed({ text });
  };
  const listeners: [string, EventListener][] = [
    ["keydown", key as EventListener],
    ["paste", paste as EventListener],
    ["pointerdown", () => end()],
    ["blur", () => end()],
  ];
  const end = () => {
    for (const view of views) for (const [type, listener] of listeners) view.removeEventListener(type, listener, true);
    if (stopTyping === end) stopTyping = null;
    // the box stops drawing its caret
    void send({ type: "typing-ended" }).catch(() => {});
  };
  for (const view of views) for (const [type, listener] of listeners) view.addEventListener(type, listener, true);
  stopTyping = end;
}
