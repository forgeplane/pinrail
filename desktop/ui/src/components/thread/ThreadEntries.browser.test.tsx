// A session another agent started: its start line and its first task name
// that agent's session, and the task shows the agent's icon.
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import type { Run } from "../../api/runtime";
import type { SessionTurn } from "../../api/types";
import type { Entry } from "../../lib/sessions";
import { cleanup, render } from "../../testing/render";
import { ThreadEntries } from "./ThreadEntries";

afterEach(cleanup);

const at = "2026-12-06T20:21:00Z";
const run = (parent: Run["parent"]): Run => ({
  id: "run_1",
  host: "local",
  agent: "codex",
  kind: "start",
  state: "running",
  terminal: null,
  folder: "/w",
  started_at: at,
  ended_at: null,
  end_reason: null,
  exit_code: null,
  exit_signal: null,
  session: { agent: "codex", id: "ses_2", agent_session: null },
  parent,
});
const turn: SessionTurn = {
  turn: 1,
  agent_turn: null,
  started_at: at,
  ended_at: null,
  end_kind: null,
  prompt: "Say hello",
  prompt_cut: false,
  reply: null,
  reply_cut: false,
};

async function show(parent: Run["parent"]) {
  const entries = [
    { kind: "run", run: run(parent), ended: false },
    { kind: "turn", turn, part: "prompt" },
  ] as Entry[];
  await render(
    <ThreadEntries
      entries={entries}
      startedAt={at}
      named={{ agent: "codex", id: "ses_2" }}
      agent="codex"
      active={null}
      footer={null}
      openReview={null}
      panelMode={false}
      reviewTo={(id) => `/reviews/${id}`}
      from={undefined}
      load={() => {}}
      onPick={() => {}}
      showReview={() => {}}
      openFromLink={() => {}}
    />,
  );
}

test("a session another agent started names that agent's session at its start and on its first task", async () => {
  await show({ agent: "claude-code", id: "ses_1", name: "Fix the login" });
  await expect.element(page.getByTestId("run-line")).toBeVisible();
  expect(page.getByTestId("run-line").element().textContent).toContain("Session started from Fix the login");
  const links = page.getByRole("link", { name: "Fix the login" });
  expect(links.elements()).toHaveLength(2);
  for (const link of links.elements()) expect(link.getAttribute("href")).toBe("/sessions/claude-code/ses_1");
  const task = page.getByLabelText("Asked by another agent");
  await expect.element(task).toBeVisible();
  expect(task.element().textContent).toContain("Say hello");
  await expect.element(task.getByRole("img", { name: "Claude Code" })).toBeVisible();
});

test("a session the person started has neither", async () => {
  await show(null);
  await expect.element(page.getByTestId("run-line")).toBeVisible();
  expect(page.getByTestId("run-line").element().textContent).toContain("Session started in Pinrail");
  await expect.element(page.getByLabelText("You asked")).toBeVisible();
  expect(page.getByLabelText("You asked").element().textContent).toContain("Say hello");
  expect(document.querySelector(".thread-message-from, .thread-message-avatar")).toBeNull();
});
