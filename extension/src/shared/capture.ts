// What the extension forwards of a shared tab: the events of the browser's
// debugger protocol, as the console entries and network updates that the
// Pinrail app keeps. Cookie and authorization headers are hidden here,
// before anything leaves the browser.

/** The most characters of one console message. */
export const MAX_MESSAGE = 8 * 1024;
/** The most frames of a stack trace. */
export const MAX_STACK = 20;
/** How deep an object in a console message is written out. */
export const MAX_DEPTH = 3;

export const REDACTED = "[redacted]";
const SECRET_HEADERS = ["cookie", "set-cookie", "authorization", "proxy-authorization"];

export type Level = "error" | "warn" | "info" | "log" | "debug";

export type StackFrame = { function: string; url: string; line: number; column: number };

export type ConsoleEntry = {
  kind: "console" | "exception" | "browser" | "navigation" | "load";
  level: Level;
  text: string;
  /** milliseconds since 1970 */
  at: number;
  url?: string;
  line?: number;
  column?: number;
  stack?: StackFrame[];
};

/** What changed of a request, by the protocol's id for it, or a navigation among the requests. */
export type NetworkUpdate = Record<string, unknown>;

export type Captured = { console?: ConsoleEntry[]; network?: NetworkUpdate[] };

type Headers = Record<string, string>;

/** The headers with the values of cookies and credentials hidden. */
export function redactHeaders(headers: Headers | undefined, redact: boolean): Headers | undefined {
  if (!headers || !redact) return headers;
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      SECRET_HEADERS.includes(name.toLowerCase()) ? REDACTED : value,
    ]),
  );
}

type Preview = {
  type: string;
  subtype?: string;
  description?: string;
  overflow?: boolean;
  properties?: { name: string; type: string; subtype?: string; value?: string; valuePreview?: Preview }[];
};

/** A value of the page, as the protocol describes it. */
export type RemoteObject = {
  type: string;
  subtype?: string;
  value?: unknown;
  unserializableValue?: string;
  description?: string;
  preview?: Preview;
};

function previewText(preview: Preview, depth: number): string {
  const array = preview.subtype === "array";
  if (depth > MAX_DEPTH) return array ? "[…]" : "{…}";
  const parts = (preview.properties ?? []).map((property) => {
    const value = property.valuePreview
      ? previewText(property.valuePreview, depth + 1)
      : property.type === "string"
        ? JSON.stringify(property.value ?? "")
        : property.type === "object" && property.subtype !== "null"
          ? property.subtype === "array"
            ? "[…]"
            : "{…}"
          : (property.value ?? property.type);
    return array ? value : `${property.name}: ${value}`;
  });
  if (preview.overflow) parts.push("…");
  const named = !array && preview.description && preview.description !== "Object" ? `${preview.description} ` : "";
  return array ? `[${parts.join(", ")}]` : `${named}{${parts.join(", ")}}`;
}

/** A console argument as text. An object is written out as far as the browser previews it. */
export function argumentText(argument: RemoteObject): string {
  if (argument.type === "string") return String(argument.value);
  if (argument.type === "undefined") return "undefined";
  if (argument.unserializableValue) return argument.unserializableValue;
  if (argument.type === "object" && argument.subtype === "null") return "null";
  if ("value" in argument && argument.type !== "object") return String(argument.value);
  // an error reads as its stack
  if (argument.subtype === "error" || !argument.preview) return argument.description ?? argument.type;
  return previewText(argument.preview, 1);
}

/** The arguments of a console call as one line, with `%s`, `%d`, `%o` and the like filled in. */
export function messageText(args: RemoteObject[]): string {
  const [first, ...rest] = args;
  if (!first) return "";
  let text: string;
  if (first.type === "string" && /%[sdifoOc]/.test(String(first.value))) {
    text = String(first.value).replace(/%([sdifoOc%])/g, (whole, kind: string) => {
      if (kind === "%") return "%";
      const next = rest.shift();
      if (!next) return whole;
      // a style changes how the message looks, not what it says
      return kind === "c" ? "" : argumentText(next);
    });
  } else {
    text = argumentText(first);
  }
  return [text, ...rest.map((argument) => argumentText(argument))].join(" ");
}

function cut(text: string): string {
  return text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE)}…` : text;
}

type CallFrame = { functionName: string; url: string; lineNumber: number; columnNumber: number };

function stack(trace: { callFrames?: CallFrame[] } | undefined): StackFrame[] | undefined {
  const frames = trace?.callFrames ?? [];
  if (frames.length === 0) return undefined;
  return frames.slice(0, MAX_STACK).map((frame) => ({
    function: frame.functionName,
    url: frame.url,
    line: frame.lineNumber + 1,
    column: frame.columnNumber + 1,
  }));
}

const CONSOLE_LEVELS: Record<string, Level> = {
  error: "error",
  assert: "error",
  warning: "warn",
  info: "info",
  debug: "debug",
};

const LOG_LEVELS: Record<string, Level> = { error: "error", warning: "warn", info: "info", verbose: "debug" };

type Params = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

function consoleCall(params: Params): ConsoleEntry {
  const frames = stack(params.stackTrace);
  const top = frames?.[0];
  return {
    kind: "console",
    level: CONSOLE_LEVELS[params.type as string] ?? "log",
    text: cut(messageText(params.args ?? [])),
    at: Math.round(params.timestamp ?? Date.now()),
    ...(top?.url ? { url: top.url, line: top.line, column: top.column } : {}),
    // where a plain log came from is its first frame; an error or a trace has more to say
    ...(frames && ["error", "assert", "trace", "warning"].includes(params.type) ? { stack: frames } : {}),
  };
}

function exception(params: Params): ConsoleEntry {
  const details = params.exceptionDetails ?? {};
  const frames = stack(details.stackTrace);
  const described: string | undefined = details.exception?.description;
  const text = described ?? [details.text, argumentText(details.exception ?? { type: "undefined" })].join(" ");
  return {
    kind: "exception",
    level: "error",
    // the stack is given apart, so the message is its first line
    text: cut(frames ? text.split("\n")[0] : text),
    at: Math.round(params.timestamp ?? Date.now()),
    ...(details.url ? { url: details.url, line: details.lineNumber + 1, column: details.columnNumber + 1 } : {}),
    ...(frames ? { stack: frames } : {}),
  };
}

function browserLog(params: Params): ConsoleEntry {
  const entry = params.entry ?? {};
  const frames = stack(entry.stackTrace);
  return {
    kind: "browser",
    level: LOG_LEVELS[entry.level as string] ?? "log",
    text: cut(String(entry.text ?? "")),
    at: Math.round(entry.timestamp ?? Date.now()),
    ...(entry.url ? { url: entry.url, ...(entry.lineNumber !== undefined ? { line: entry.lineNumber + 1 } : {}) } : {}),
    ...(frames ? { stack: frames } : {}),
  };
}

function marker(kind: "navigation" | "load", url: string): Captured {
  const at = Date.now();
  const text = kind === "navigation" ? `Navigated to ${url}` : "The page finished loading";
  return {
    console: [{ kind, level: "info", text, at }],
    network: [{ marker: kind, url, at }],
  };
}

/** The most characters of a WebSocket message that are kept. */
export const MAX_FRAME_TEXT = 4096;

/** A WebSocket frame: its direction, its opcode, and its text cut at the limit, or the size of binary data. */
function socketFrame(direction: "sent" | "received", frame: { opcode?: number; payloadData?: string } | undefined) {
  const opcode = frame?.opcode ?? 1;
  const data = frame?.payloadData ?? "";
  const at = Date.now();
  // binary data comes as base64
  if (opcode !== 1)
    return { direction, at, opcode, bytes: Math.floor((data.length * 3) / 4) - (data.match(/=*$/)?.[0].length ?? 0) };
  return { direction, at, opcode, text: data.slice(0, MAX_FRAME_TEXT), length: data.length };
}

/**
 * What to forward of one event of the debugger protocol from a shared tab,
 * if anything. `redact` hides cookie and authorization headers.
 */
export function capture(method: string, params: Params, redact: boolean): Captured | null {
  const key: string | undefined = params.requestId;
  switch (method) {
    case "Runtime.consoleAPICalled":
      return { console: [consoleCall(params)] };
    case "Runtime.exceptionThrown":
      return { console: [exception(params)] };
    case "Log.entryAdded":
      return { console: [browserLog(params)] };
    case "Page.frameNavigated":
      // the page itself, not a frame inside it
      return params.frame?.parentId ? null : marker("navigation", params.frame?.url ?? "");
    case "Page.loadEventFired":
      return marker("load", "");
    case "Network.requestWillBeSent": {
      const redirect = params.redirectResponse;
      return {
        network: [
          {
            key,
            url: params.request.url,
            method: params.request.method,
            type: String(params.type ?? "other").toLowerCase(),
            at: Math.round((params.wallTime ?? Date.now() / 1000) * 1000),
            started: params.timestamp,
            request_headers: redactHeaders(params.request.headers, redact),
            ...(params.request.hasPostData ? { has_body: true } : {}),
            ...(redirect ? { redirect: { url: redirect.url, status: redirect.status } } : {}),
          },
        ],
      };
    }
    case "Network.requestWillBeSentExtraInfo":
      return { network: [{ key, request_headers: redactHeaders(params.headers, redact) }] };
    case "Network.responseReceived": {
      const response = params.response ?? {};
      return {
        network: [
          {
            key,
            status: response.status,
            status_text: response.statusText,
            mime: response.mimeType,
            protocol: response.protocol,
            ...(response.remoteIPAddress ? { remote: `${response.remoteIPAddress}:${response.remotePort}` } : {}),
            ...(response.fromDiskCache ? { from_cache: true } : {}),
            response_headers: redactHeaders(response.headers, redact),
          },
        ],
      };
    }
    case "Network.responseReceivedExtraInfo":
      return { network: [{ key, response_headers: redactHeaders(params.headers, redact) }] };
    case "Network.loadingFinished":
      return { network: [{ key, size: params.encodedDataLength, ended: params.timestamp }] };
    case "Network.loadingFailed":
      return {
        network: [
          {
            key,
            failed: params.blockedReason ? `blocked: ${params.blockedReason}` : params.errorText,
            ...(params.canceled ? { canceled: true } : {}),
            ended: params.timestamp,
          },
        ],
      };
    case "Network.webSocketCreated":
      return { network: [{ key, url: params.url, method: "GET", type: "websocket", at: Date.now() }] };
    case "Network.webSocketHandshakeResponseReceived":
      return {
        network: [
          {
            key,
            status: params.response?.status,
            status_text: params.response?.statusText,
            response_headers: redactHeaders(params.response?.headers, redact),
          },
        ],
      };
    case "Network.webSocketFrameSent":
      return { network: [{ key, count: { frames_sent: 1 }, frame: socketFrame("sent", params.response) }] };
    case "Network.webSocketFrameReceived":
      return { network: [{ key, count: { frames_received: 1 }, frame: socketFrame("received", params.response) }] };
    case "Network.webSocketFrameError":
      return { network: [{ key, failed: params.errorMessage }] };
    case "Network.webSocketClosed":
      return { network: [{ key, closed: true }] };
    default:
      return null;
  }
}
