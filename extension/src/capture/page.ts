// Light capture, in the page's own world: what the page logs to its console
// and the errors it does not catch, as the console entries the Pinrail app
// keeps, without the browser's debugger. The relay script in the extension's
// world takes them on to the extension. It runs before the page's scripts.

type StackFrame = { function: string; url: string; line: number; column: number };

const MAX_MESSAGE = 8 * 1024;
const MAX_STACK = 20;
const MAX_DEPTH = 3;
const MAX_PROPERTIES = 5;
const EVENT = "pinrail:console";

const scope = globalThis as typeof globalThis & { pinrailConsole?: boolean };

/** The frames of a V8 stack, from `skip` on. */
function frames(stack: string | undefined, skip: number): StackFrame[] {
  const found: StackFrame[] = [];
  for (const line of (stack ?? "").split("\n").slice(1 + skip)) {
    const m = /^\s*at (?:(.*?) \()?(.*?):(\d+):(\d+)\)?$/.exec(line);
    if (m) found.push({ function: m[1] ?? "", url: m[2], line: Number(m[3]), column: Number(m[4]) });
    if (found.length >= MAX_STACK) break;
  }
  return found;
}

/** A value as the browser's console previews it: `{items: 2, coupon: null}`. */
function describe(value: unknown, depth: number, seen: Set<unknown>): string {
  if (typeof value === "string") return depth === 0 ? value : JSON.stringify(value);
  if (value === null) return "null";
  if (typeof value === "undefined") return "undefined";
  if (typeof value === "function") return `ƒ ${value.name || "anonymous"}()`;
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value !== "object") return String(value);
  if (value instanceof Error) return depth === 0 ? (value.stack ?? String(value)) : `${value.name}: ${value.message}`;
  if (seen.has(value)) return "[Circular]";
  if (depth >= MAX_DEPTH) return Array.isArray(value) ? "[…]" : "{…}";
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      const shown = value.slice(0, MAX_PROPERTIES * 2).map((v) => describe(v, depth + 1, seen));
      if (value.length > shown.length) shown.push("…");
      return `[${shown.join(", ")}]`;
    }
    if (value instanceof Element) {
      const id = value.id ? `#${value.id}` : "";
      const cls = value.classList.length ? `.${[...value.classList].join(".")}` : "";
      return `${value.localName}${id}${cls}`;
    }
    const keys = Object.keys(value);
    const shown = keys
      .slice(0, MAX_PROPERTIES)
      .map((key) => `${key}: ${describe((value as Record<string, unknown>)[key], depth + 1, seen)}`);
    if (keys.length > shown.length) shown.push("…");
    const name = value.constructor?.name;
    return `${name && name !== "Object" ? `${name} ` : ""}{${shown.join(", ")}}`;
  } finally {
    seen.delete(value);
  }
}

/** The arguments of a console call as one line, with `%s`, `%d`, `%o` and the like filled in. */
function message(args: unknown[]): string {
  const [first, ...rest] = args;
  let text: string;
  if (typeof first === "string" && /%[sdifoOc]/.test(first)) {
    text = first.replace(/%([sdifoOc%])/g, (whole, kind: string) => {
      if (kind === "%") return "%";
      if (rest.length === 0) return whole;
      const next = rest.shift();
      // a style changes how the message looks, not what it says
      return kind === "c" ? "" : describe(next, kind === "s" ? 0 : 1, new Set());
    });
  } else {
    text = describe(first, 0, new Set());
  }
  const all = [text, ...rest.map((value) => describe(value, 0, new Set()))].join(" ");
  return all.length > MAX_MESSAGE ? `${all.slice(0, MAX_MESSAGE)}…` : all;
}

function emit(entry: Record<string, unknown>) {
  document.dispatchEvent(new CustomEvent(EVENT, { detail: JSON.stringify(entry) }));
}

const LEVELS: Record<string, string> = {
  log: "log",
  info: "info",
  warn: "warn",
  error: "error",
  debug: "debug",
  trace: "log",
  assert: "error",
};

if (!scope.pinrailConsole) {
  scope.pinrailConsole = true;
  for (const [method, level] of Object.entries(LEVELS)) {
    const console_ = console as unknown as Record<string, (...args: unknown[]) => void>;
    const original = console_[method];
    if (typeof original !== "function") continue;
    console_[method] = function (this: unknown, ...args: unknown[]) {
      try {
        const asserted = method === "assert";
        if (!asserted || !args[0]) {
          const said = asserted ? ["Assertion failed:", ...args.slice(1)] : args;
          // this function and the Error's own line are not the page's
          const stack = frames(new Error().stack, 1);
          const top = stack[0];
          emit({
            kind: "console",
            level,
            text: message(said),
            at: Date.now(),
            ...(top ? { url: top.url, line: top.line, column: top.column } : {}),
            ...(["error", "warn", "trace", "assert"].includes(method) && stack.length ? { stack } : {}),
          });
        }
      } catch {
        // the page's console works whatever happens here
      }
      return original.apply(this, args);
    };
  }

  addEventListener(
    "error",
    (event) => {
      // a resource that failed to load is a request, not an error of a script
      if (!(event instanceof ErrorEvent)) return;
      const error = event.error as Error | undefined;
      const stack = frames(error?.stack, 0);
      emit({
        kind: "exception",
        level: "error",
        text: error instanceof Error ? `Uncaught ${error.name}: ${error.message}` : event.message,
        at: Date.now(),
        ...(event.filename ? { url: event.filename, line: event.lineno, column: event.colno } : {}),
        ...(stack.length ? { stack } : {}),
      });
    },
    true,
  );

  addEventListener("unhandledrejection", (event) => {
    const reason = event.reason as unknown;
    const stack = reason instanceof Error ? frames(reason.stack, 0) : [];
    emit({
      kind: "exception",
      level: "error",
      text: `Uncaught (in promise) ${reason instanceof Error ? `${reason.name}: ${reason.message}` : describe(reason, 1, new Set())}`,
      at: Date.now(),
      ...(stack.length ? { stack, url: stack[0].url, line: stack[0].line, column: stack[0].column } : {}),
    });
  });
}

export {};
