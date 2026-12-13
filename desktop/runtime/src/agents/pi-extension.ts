// Pinrail's extension for Pi, installed by Pinrail when Pi is connected,
// and removed when it is removed: Pinrail rewrites this file, so
// add your own extensions beside it instead of editing it. It reports the
// session's state to Pinrail by running `pinrail hook pi <event>` with JSON
// on its input, as the hooks of other agents do. What the hook prints for a
// prompt, such as the tab the person shared, goes to the model as a hidden
// message when the turn starts.
import { spawn, spawnSync } from "node:child_process";

const cli = process.env.PINRAIL_CLI || "pinrail";

/** The part of Pi's extension API this extension uses. */
interface Context {
  cwd: string;
  sessionManager: { getSessionId(): string; getSessionFile(): string | null | undefined };
}
interface Message {
  role: string;
  stopReason?: string;
  errorMessage?: string;
  content?: { type: string; text?: string }[];
}
interface PiEvent {
  message?: Message;
  reason?: string;
  text?: string;
  source?: string;
  streamingBehavior?: string;
  toolName?: string;
  kind?: string;
  title?: string;
  aborted?: boolean;
  messages?: Message[];
  messageType?: string;
}
/** What a turn's start may add: a message for the model, hidden from the person. */
interface TurnStart {
  message: { customType: string; content: string; display: boolean };
}
interface Pi {
  on(event: string, handler: (event: PiEvent, ctx: Context) => void | Promise<TurnStart | undefined>): void;
}

/** How long the start of a turn waits for what the prompt's hook prints. */
const NOTE_WITHIN = 1500;

/** The JSON a hook reads on its input. */
function bodyOf(ctx: Context, fields: Record<string, unknown>): string {
  return JSON.stringify({
    session_id: ctx.sessionManager.getSessionId(),
    transcript_path: ctx.sessionManager.getSessionFile() ?? null,
    cwd: ctx.cwd,
    // Pi runs as node: the hook takes the agent's process from here
    pid: process.pid,
    ...fields,
  });
}

export default function (pi: Pi) {
  const report = (event: string, ctx: Context, fields: Record<string, unknown> = {}, sync = false) => {
    const body = bodyOf(ctx, fields);
    if (sync) {
      // Pi exits right after session_shutdown, before an async child reads
      try {
        // without a console window of its own on Windows
        spawnSync(cli, ["hook", "pi", event], {
          input: body,
          stdio: ["pipe", "ignore", "ignore"],
          timeout: 1500,
          windowsHide: true,
        });
      } catch {
        // a report Pinrail misses must never stop Pi
      }
      return;
    }
    try {
      // without a console window of its own on Windows
      const child = spawn(cli, ["hook", "pi", event], { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
      child.on("error", () => {});
      child.stdin.on("error", () => {});
      child.stdin.end(body);
    } catch {
      // a report Pinrail misses must never stop Pi
    }
  };
  /** Reports like `report`, and gives what the hook printed, or nothing after NOTE_WITHIN. */
  const printed = (event: string, ctx: Context, fields: Record<string, unknown>): Promise<string> =>
    new Promise((resolve) => {
      const body = bodyOf(ctx, fields);
      let out = "";
      const timer = setTimeout(() => resolve(""), NOTE_WITHIN);
      const done = (text: string) => {
        clearTimeout(timer);
        resolve(text);
      };
      try {
        const child = spawn(cli, ["hook", "pi", event], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
        child.on("error", () => done(""));
        child.stdin.on("error", () => {});
        child.stdout.on("data", (chunk: Buffer) => (out += chunk.toString()));
        child.on("close", () => done(out));
        child.stdin.end(body);
      } catch {
        // a report Pinrail misses must never stop Pi
        done("");
      }
    });
  // the turn's reply and how it ended, from its last assistant message
  let last: Record<string, unknown> = {};
  pi.on("session_start", (e, ctx) => report("session-start", ctx, { reason: e.reason }));
  // what the hook of the last prompt prints, read when its turn starts
  let note: Promise<string> | null = null;
  // the messages sent while Pi works that it has not taken yet
  let queued = 0;
  pi.on("input", (e, ctx) => {
    if (e.source === "extension") return;
    const fields = { prompt: e.text, streaming: e.streamingBehavior ?? null };
    if (e.streamingBehavior) {
      queued += 1;
      report("prompt", ctx, fields);
    } else note = printed("prompt", ctx, fields);
  });
  // Pi adds a queued message to the conversation when it takes it
  pi.on("message_start", (e, ctx) => {
    if (queued === 0 || e.message?.role !== "user") return;
    queued -= 1;
    report("taken", ctx, {});
  });
  pi.on("before_agent_start", async (e) => {
    const waiting = note;
    note = null;
    if (!waiting || e.messageType !== "user") return undefined;
    const text = (await waiting).trim();
    return text ? { message: { customType: "pinrail", content: text, display: false } } : undefined;
  });
  pi.on("tool_execution_start", (e, ctx) => report("tool", ctx, { tool_name: e.toolName }));
  pi.on("ui_prompt_start", (e, ctx) => report("waiting", ctx, { kind: e.kind, title: e.title }));
  pi.on("ui_prompt_end", (e, ctx) => report("answered", ctx, { kind: e.kind }));
  pi.on("agent_end", (e) => {
    const message = [...(e.messages ?? [])].reverse().find((m) => m.role === "assistant");
    last = {
      stop_reason: message?.stopReason ?? null,
      error: message?.errorMessage ?? null,
      reply: (message?.content ?? [])
        .filter((c) => c.type === "text")
        .map((c) => c.text ?? "")
        .join(""),
    };
  });
  pi.on("agent_settled", (e, ctx) => {
    report("stop", ctx, { aborted: e.aborted, ...last });
    last = {};
    queued = 0;
  });
  pi.on("session_shutdown", (e, ctx) => report("session-end", ctx, { reason: e.reason }, true));
}
