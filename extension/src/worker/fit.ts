// How much of an element's HTML or an evaluation's result one answer
// carries. Printed, it is cut short to suit an agent's context. Saved to a
// file with --out, it carries all of it, up to what one message of the
// link may hold.

/** The most characters of HTML or a result an answer prints. */
export const MAX_SHOWN = 64 * 1024;
/** The most bytes of HTML or a result, as JSON, an answer saved to a file carries; the link takes 8 MiB in one message. */
export const MAX_SAVED = 6 * 1024 * 1024;

/** The size of a text in the link's message: its JSON, as UTF-8. */
const sent = (text: string) => new TextEncoder().encode(JSON.stringify(text)).length;

/** The text cut to fit one answer: at {@link MAX_SHOWN} characters, or when it is saved, at {@link MAX_SAVED} bytes. */
export function fit(text: string, saved: boolean): string {
  if (!saved) return text.slice(0, MAX_SHOWN);
  let kept = text;
  for (let size = sent(kept); size > MAX_SAVED; size = sent(kept)) {
    kept = kept.slice(0, Math.floor((kept.length * MAX_SAVED * 0.95) / size));
  }
  return kept;
}

/**
 * An evaluation's result for a file: a string as it is, and any other
 * value as JSON, or as the page describes it when it has no JSON.
 */
export function saved(type: string | undefined, value: unknown, json: string | undefined, description?: string) {
  const text = typeof value === "string" ? value : (json ?? description ?? "undefined");
  const kept = fit(text, true);
  return { type, text: kept, cut: kept.length < text.length, length: text.length };
}
