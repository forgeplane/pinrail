// The agent's terminal in the side panel. The run and the attach socket are
// stood in for, as the test core has no terminal host: the "program" echoes
// what it receives.

import { pinrail } from "../helpers/pinrail";
import { attribute, expect, press, test, text } from "./fixtures";

test("the terminal shows in the side panel, and takes typing", async ({ panel }) => {
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: `firefox-terminal-${Date.now()}` };
  expect(pinrail(["status", "--start", "Fix the login redirect"], { env }).code).toBe(0);
  await panel.evaluate(() => {
    const page = window as unknown as { received: string; WebSocket: unknown };
    page.received = "";
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      const answer = (json: unknown) => new Response(JSON.stringify(json), { status: 200 });
      if (/\/api\/v1\/terminals\/[^/]+\/tickets/.test(url)) return answer({ ticket: "t" });
      if (!/\/api\/v1\/runs\?/.test(url)) return real(input, init);
      const run = { id: "run_1", host: "local", agent: "claude-code", state: "running", terminal: "local:t_1" };
      return answer({ runs: [{ ...run, folder: "/work", started_at: new Date().toISOString() }] });
    };
    page.WebSocket = class extends EventTarget {
      static OPEN = 1;
      readyState = 1;
      bufferedAmount = 0;
      onopen: ((e: Event) => void) | null = null;
      onmessage: ((e: MessageEvent) => void) | null = null;
      private offset = 0;
      constructor() {
        super();
        setTimeout(() => {
          this.onopen?.(new Event("open"));
          this.dispatchEvent(new Event("open"));
          this.say({ t: "hello", v: 1, role: "observer", cols: 80, rows: 24 });
          this.say({ t: "snapshot_begin", format: "vt", cols: 80, rows: 24, cut: 0 });
          this.give(new Uint8Array([2, ...new TextEncoder().encode("Claude Code ready\r\n> ")]).buffer);
          this.say({ t: "snapshot_end" });
        });
      }
      private give(data: unknown) {
        const event = new MessageEvent("message", { data });
        this.onmessage?.(event);
        this.dispatchEvent(event);
      }
      private say(message: object) {
        this.give(JSON.stringify(message));
      }
      send(data: string | Uint8Array) {
        if (typeof data === "string" || data[0] !== 0x10) return;
        const typed = data.slice(1);
        page.received += new TextDecoder().decode(typed);
        const output = new Uint8Array(9 + typed.length);
        output[0] = 1;
        new DataView(output.buffer).setBigUint64(1, BigInt(this.offset), true);
        output.set(typed, 9);
        this.offset += typed.length;
        this.give(output.buffer);
      }
      close() {}
    };
  });
  await press(panel, "Fix the login redirect");
  await expect.poll(() => text(panel, '[data-testid="terminal-bar"]')).toContain("click to take control");
  const typed = () => panel.evaluate(() => (window as unknown as { received: string }).received);
  const focused = () => attribute(panel, "textarea:focus", "aria-label");
  const canvas = await panel.evaluate(() => {
    const { left, right, top } = document.querySelector(".ghostty-canvas")!.getBoundingClientRect();
    return { left, right, top };
  });

  // on the terminal's rows
  await panel.mouse.click(canvas.left + 40, canvas.top + 40);
  await expect.poll(focused).toBe("Terminal input");
  await panel.keyboard.type("ls");
  await expect.poll(typed).toBe("ls");

  // beside them, as the terminal has the size of another window
  await panel.evaluate(() => (document.activeElement as HTMLElement).blur());
  await panel.mouse.click(canvas.right + 40, canvas.top + 40);
  await expect.poll(focused).toBe("Terminal input");
  await panel.keyboard.type(" -A");
  await expect.poll(typed).toBe("ls -A");
});
