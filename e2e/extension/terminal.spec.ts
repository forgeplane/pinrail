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

/** A session the CLI started, with `steps` statuses after its start, and its Pinrail id. */
async function startedSession(task: string, steps = 0) {
  const agentSession = `term-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", task], { env }).code).toBe(0);
  const { url } = loadState();
  // the steps straight to the server, as the CLI sends them, one after another
  for (let step = 1; step <= steps; step++) {
    const sent = await fetch(`${url}/api/v1/sessions/claude-code/${agentSession}/status`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: `Step ${step}`, kind: "step" }),
    });
    expect(sent.status, await sent.text()).toBeLessThan(300);
  }
  const { sessions } = (await (await fetch(`${url}/api/v1/sessions`)).json()) as {
    sessions: { id: string; agent_session: string | null }[];
  };
  return sessions.find((s) => s.agent_session === agentSession)!.id;
}

/** Stands in for the session's live run and its terminal on `panel`. The
 *  control requests the panel sends go into `controls`. */
async function standInRun(panel: Page, session: string, controls: boolean[] = []) {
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
      if (typeof message === "string") {
        const sent = JSON.parse(message) as { t: string; take?: boolean };
        if (sent.t === "control") controls.push(sent.take === true);
        return;
      }
      if (message[0] !== 0x10) return;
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
  const session = await startedSession("Fix the login redirect", 40);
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

  // a click below its rows gives it the keyboard too
  const pane = (await panel.locator(".terminal-surface").boundingBox())!;
  await panel.evaluate(() => (document.activeElement as HTMLElement).blur());
  await panel.mouse.click(pane.x + 40, pane.y + pane.height - 10);
  await panel.keyboard.type(" -A");
  await expect.poll(() => received.join("")).toBe("ls -A");

  // the thread is a click away, and opens at its newest entry
  await panel.getByRole("tab", { name: "Thread" }).click();
  await expect(panel.getByLabel("Thread").getByText("Step 40", { exact: true })).toBeInViewport();
});

test("a session started in the side panel takes control of its terminal, which fits the panel", async ({
  context,
  worker,
  extensionId,
}) => {
  const session = await startedSession("Start from the panel");
  const controls: boolean[] = [];
  const panel = await pairedPanel(
    context,
    worker,
    extensionId,
    [...BASE, "terminals:attach", "runs:control"],
    async (page) => {
      await standInRun(page, session, controls);
      await page.route(/\/api\/v1\/agents\/startable/, (route) =>
        route.fulfill({
          json: {
            agents: [
              {
                id: "claude-code",
                name: "Claude Code",
                program: "claude",
                installed: true,
                version: "2.0",
                preferred: true,
              },
            ],
          },
        }),
      );
      await page.route(/\/api\/v1\/runs$/, (route) =>
        route.fulfill({
          status: 201,
          json: {
            run: { id: "run_1", host: "local", agent: "claude-code", state: "running", terminal: "local:t_1" },
            session: { agent: "claude-code", id: session, agent_session: null },
          },
        }),
      );
    },
  );
  await panel.getByRole("button", { name: "New session" }).click();
  await panel.getByRole("button", { name: "Folder", exact: true }).click();
  await panel.keyboard.type("/work");
  await panel.keyboard.press("Enter");
  await panel.getByRole("button", { name: "Start" }).click();

  await expect(panel.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => controls).toEqual([true]);
});

test("a session opened from the list only watches its terminal", async ({ context, worker, extensionId }) => {
  const session = await startedSession("Watch from the panel");
  const controls: boolean[] = [];
  const panel = await pairedPanel(context, worker, extensionId, [...BASE, "terminals:attach"], async (page) => {
    await standInRun(page, session, controls);
  });
  await panel.getByRole("button", { name: /Watch from the panel/ }).click();
  await expect(panel.getByTestId("terminal-bar").getByRole("status")).toHaveText(/click to take control/);
  await panel.waitForTimeout(500);
  expect(controls).toEqual([]);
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

test("a message waiting for the agent shows above the message box, beside the terminal and the thread", async ({
  context,
  worker,
  extensionId,
}) => {
  const session = await startedSession("Fix the signup form");
  const panel = await pairedPanel(context, worker, extensionId, [...BASE, "terminals:attach"], async (page) => {
    await standInRun(page, session);
  });
  await panel.getByRole("button", { name: /Fix the signup form/ }).click();
  await expect(panel.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
  await panel.getByRole("textbox", { name: "Message to the agent" }).fill("Check the email field too");
  await panel.getByRole("button", { name: "Send" }).click();

  const waiting = panel.getByRole("list", { name: "Messages waiting for the agent" });
  await expect(waiting.getByText("Check the email field too")).toBeVisible();
  if (shots) await panel.screenshot({ path: `${shots}/panel-queued.png` });
  await panel.getByRole("tab", { name: "Thread" }).click();
  await expect(waiting.getByText("Check the email field too")).toBeVisible();

  // deleted while it waits
  await waiting.getByRole("button", { name: "Delete the message" }).click();
  await expect(waiting).toHaveCount(0);
});
