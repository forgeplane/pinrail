// The agent's terminal in the side panel. The runs list, the ticket and the
// attach socket are stood in for, as the test core has no terminal host:
// the "program" echoes what it receives.

import type { Page } from "@playwright/test";
import { pinrail } from "../helpers/pinrail";
import { loadState } from "../helpers/state";
import { expect, test } from "./fixtures";
import { pairedPanel } from "./pairing";

const shots = process.env.PANEL_SHOTS;
const BASE = ["sessions:read", "sessions:message", "sessions:files", "browser:link"];

/** A session the CLI started, and its Pinrail id. */
async function startedSession(task: string) {
  const agentSession = `term-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", task], { env }).code).toBe(0);
  const { url } = loadState();
  const { sessions } = (await (await fetch(`${url}/api/v1/sessions`)).json()) as {
    sessions: { id: string; agent_session: string | null }[];
  };
  return sessions.find((s) => s.agent_session === agentSession)!.id;
}

/** Stands in for the session's live run and its terminal on `panel`. */
async function standInRun(panel: Page, session: string) {
  const run = {
    id: "run_1",
    host: "local",
    agent: "claude-code",
    state: "running",
    terminal: "local:t_1",
    folder: "/work",
    started_at: new Date().toISOString(),
    session: { agent: "claude-code", id: session, agent_session: null },
  };
  await panel.route(/\/api\/v1\/runs\?/, (route) => route.fulfill({ json: { runs: [run] } }));
  await panel.route(/\/api\/v1\/terminals\/[^/]+\/tickets/, (route) => route.fulfill({ json: { ticket: "t" } }));
  const received: string[] = [];
  await panel.routeWebSocket(/\/api\/v1\/terminals\/[^/]+\/attach/, (ws) => {
    let offset = 0;
    const output = (text: string) => {
      const bytes = Buffer.from(text);
      const message = Buffer.alloc(9 + bytes.length);
      message[0] = 0x01;
      message.writeBigUInt64LE(BigInt(offset), 1);
      bytes.copy(message, 9);
      offset += bytes.length;
      ws.send(message);
    };
    ws.send(JSON.stringify({ t: "hello", v: 1, role: "observer", cols: 80, rows: 24 }));
    ws.send(JSON.stringify({ t: "snapshot_begin", format: "vt", cols: 80, rows: 24, cut: 0 }));
    ws.send(Buffer.concat([Buffer.from([0x02]), Buffer.from("\x1b[1mClaude Code\x1b[0m ready\r\n> ")]));
    ws.send(JSON.stringify({ t: "snapshot_end" }));
    ws.onMessage((message) => {
      if (typeof message === "string" || message[0] !== 0x10) return;
      const text = message.subarray(1).toString();
      received.push(text);
      output(text);
    });
  });
  return received;
}

test("a session's live terminal shows in the side panel, and takes typing", async ({
  context,
  worker,
  extensionId,
}) => {
  const session = await startedSession("Fix the login redirect");
  let received: string[] = [];
  const panel = await pairedPanel(context, worker, extensionId, [...BASE, "terminals:attach"], async (page) => {
    received = await standInRun(page, session);
  });
  await panel.getByRole("button", { name: /Fix the login redirect/ }).click();
  await expect(panel.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
  const bar = panel.getByTestId("terminal-bar");
  await expect(bar.getByRole("status")).toHaveText(/click to take control/);
  if (shots) await panel.screenshot({ path: `${shots}/panel-terminal.png` });

  await panel.locator(".terminal-surface").click();
  await panel.keyboard.type("ls");
  await expect.poll(() => received.join("")).toBe("ls");

  // the thread is a click away
  await panel.getByRole("tab", { name: "Thread" }).click();
  await expect(panel.getByLabel("Thread")).toContainText("Fix the login redirect");
});

test("a browser not granted terminals shows the thread alone", async ({ context, worker, extensionId }) => {
  const session = await startedSession("Tidy the footer");
  const panel = await pairedPanel(context, worker, extensionId, BASE, async (page) => {
    await standInRun(page, session);
  });
  await panel.getByRole("button", { name: /Tidy the footer/ }).click();
  await expect(panel.getByLabel("Thread")).toContainText("Tidy the footer");
  await expect(panel.getByRole("tab", { name: "Terminal" })).toHaveCount(0);
});
