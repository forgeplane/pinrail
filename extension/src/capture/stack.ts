// The stack of an error as the browser writes it, read into its frames.

export type StackFrame = { function: string; url: string; line: number; column: number };

/** The most frames kept of a stack. */
const MAX_STACK = 20;

/** Chrome's `    at name (url:1:2)` or `    at url:1:2`. */
const CHROME = /^\s*at (?:(.*?) \()?(.*?):(\d+):(\d+)\)?$/;
/** Firefox's `name@url:1:2`, with nothing before the `@` outside a function. */
const FIREFOX = /^([^@]*)@(.*?):(\d+):(\d+)$/;

/** The frames of a stack, from `skip` on. */
export function frames(stack: string | undefined, skip: number): StackFrame[] {
  const found: StackFrame[] = [];
  for (const line of (stack ?? "").split("\n")) {
    const m = CHROME.exec(line) ?? FIREFOX.exec(line);
    if (m) found.push({ function: m[1] ?? "", url: m[2], line: Number(m[3]), column: Number(m[4]) });
    if (found.length >= MAX_STACK + skip) break;
  }
  return found.slice(skip);
}

/** An error with its stack. Firefox's stack leaves out the message, which Chrome's starts with. */
export function errorText(error: Error): string {
  const said = String(error);
  if (!error.stack) return said;
  return error.stack.startsWith(said) || CHROME.test(error.stack.split("\n")[1] ?? "")
    ? error.stack
    : `${said}\n${error.stack.trimEnd()}`;
}
