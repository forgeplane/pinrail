// Recording a shared tab: the steps the person takes on the page, as the
// recorder script describes them, and the window of them that
// `pinrail browser replay` reads. The recording stays in the browser.

/** How long the extension keeps a tab's recording, in milliseconds. */
export const KEPT_FOR = 5 * 60_000;
/** How much `pinrail browser replay` reads when the agent does not say. */
export const REPLAYED = 2 * 60_000;
/** The most characters of the text typed into a field that a step keeps. */
export const MAX_TYPED = 200;
/** The most characters of an element's label. */
const MAX_LABEL = 80;

/** Something the person did on the page. */
export type Step = {
  at: number;
  kind: "click" | "type" | "select" | "press" | "submit" | "navigation";
  /** the element it was done to, as a CSS selector */
  selector?: string;
  /** the element's name as a person reads it, such as its text or label */
  label?: string;
  /** what was typed, for a plain text field */
  text?: string;
  /** how many characters the field holds after typing */
  chars?: number;
  /** the option chosen in a select */
  value?: string;
  /** the key pressed, such as Enter */
  key?: string;
  url: string;
};

/** The fields whose text a step keeps; the others keep only its length. */
const PLAIN = new Set(["text", "search", "number", "url", "range", "color", "date", "time", "month", "week"]);

const clip = (text: string, most: number) => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > most ? `${clean.slice(0, most - 1)}…` : clean;
};

/** The name of an element as a person reads it. */
export function labelOf(element: Element): string {
  const field = element as HTMLInputElement;
  const labelled = field.labels?.[0]?.textContent;
  const named =
    element.getAttribute("aria-label") ||
    labelled ||
    (element.tagName === "INPUT" ? "" : element.textContent) ||
    element.getAttribute("placeholder") ||
    element.getAttribute("title") ||
    element.getAttribute("alt") ||
    element.getAttribute("name") ||
    "";
  return clip(named, MAX_LABEL);
}

/** The element a click is about: the button, link or field around what was clicked. */
export function clickTarget(element: Element): Element {
  return (
    element.closest(
      "button, a[href], input, select, textarea, label, summary, [role=button], [role=link], [role=tab], [role=menuitem], [role=option], [role=checkbox]",
    ) ?? element
  );
}

/** The step of a field the person typed into, without its text unless it is a plain text field. */
export function typedStep(
  field: HTMLInputElement | HTMLTextAreaElement,
  selector: string,
  at: number,
  url: string,
): Step {
  const step: Step = { at, kind: "type", selector, label: labelOf(field), chars: field.value.length, url };
  const plain = field.tagName === "TEXTAREA" || PLAIN.has((field as HTMLInputElement).type);
  const secret = /pass|secret|token|card|cc-|cvc|cvv|otp|one-time|pin\b/i.test(
    `${field.getAttribute("name") ?? ""} ${field.id} ${field.getAttribute("autocomplete") ?? ""}`,
  );
  if (plain && !secret) step.text = field.value.slice(0, MAX_TYPED);
  return step;
}

/** Whether an element is a field the person types into. */
export function isTextField(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  if (element.tagName === "TEXTAREA") return true;
  if (element.tagName !== "INPUT") return false;
  return !["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden"].includes(
    (element as HTMLInputElement).type,
  );
}

/** The window `pinrail browser replay` reads: the `last` milliseconds before
 *  the person's last message, or before now when they sent none since the
 *  oldest step kept. */
export function replayWindow(
  now: number,
  last: number,
  sentAt: number | null,
): { from: number; to: number; marked: boolean } {
  const marked = sentAt !== null && sentAt > now - KEPT_FOR;
  const to = marked ? sentAt : now;
  return { from: to - last, to, marked };
}
