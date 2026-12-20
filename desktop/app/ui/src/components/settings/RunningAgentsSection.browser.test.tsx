// Settings › Running agents against the fake core: the host's running
// agents are listed with their sessions, Open goes to a session, and Stop
// and Stop all stop the agents.
import { useLocation } from "react-router";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { Run } from "../../api/runtime";
import { core } from "../../testing/core";
import { session } from "../../testing/items";
import { cleanup, render } from "../../testing/render";
import { RunningAgentsSection } from "./RunningAgentsSection";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

const host = vi.hoisted(() => ({ runs: [] as Run[], stopped: [] as [string, boolean][] }));
vi.mock("../../api/runtime", async (real) => {
  const actual = await real<typeof import("../../api/runtime")>();
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      runs: async () => ({ runs: host.runs }),
      host: async () => ({
        id: "local",
        link: { enabled: true, state: "ready" },
        info: { version: "0.7.0", started_at: "2026-12-12T09:46:05Z", terminals: 2 },
      }),
      stop: async (id: string, force = false) => void host.stopped.push([id, force]),
    },
  };
});

afterEach(() => {
  host.runs = [];
  host.stopped = [];
  cleanup();
  core.reset();
});

const run = (id: string, agent: string, sessionId: string, folder: string): Run => ({
  id,
  host: "local",
  agent,
  state: "running",
  terminal: `local:t_${id}`,
  folder,
  started_at: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  ended_at: null,
  end_reason: null,
  exit_code: null,
  exit_signal: null,
  session: { agent, id: sessionId, agent_session: null },
});

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

async function twoRunning(onClose = () => {}) {
  host.runs = [run("r1", "claude-code", "ses_1", "/work/app"), run("r2", "codex", "ses_2", "/work/api")];
  core.answer("sessions", {
    sessions: [
      session({ id: "ses_1", name: "Fix the login" }),
      session({ id: "ses_2", agent: "codex", name: "Update the client" }),
    ],
    total: 2,
  });
  await render(
    <>
      <RunningAgentsSection open onClose={onClose} />
      <Where />
    </>,
  );
  await expect.element(page.getByText("Fix the login")).toBeVisible();
}

test("lists each running agent with its session, folder and host", async () => {
  await twoRunning();
  await expect.element(page.getByText("2 agents run in the terminal host.", { exact: false })).toBeVisible();
  await expect.element(page.getByText("Update the client")).toBeVisible();
  const details = page
    .getByTestId("running-agent-detail")
    .elements()
    .map((e) => e.textContent);
  expect(details).toEqual(["Idle · app · running for 3h", "Idle · api · running for 3h"]);
  await expect.element(page.getByText("Pinrail Host 0.7.0")).toBeVisible();
  // only the sessions whose agent runs
  expect(core.calls("sessions")[0][0]).toMatchObject({ running: "true" });
});

test("an agent on a server names the server", async () => {
  host.runs = [
    { ...run("r1", "claude-code", "ses_1", "/root"), host: "h_1", host_name: "hetzner" },
    { ...run("r2", "codex", "ses_2", "/work/api"), host_name: "This computer" },
  ];
  core.answer("sessions", { sessions: [], total: 0 });
  await render(<RunningAgentsSection open onClose={() => {}} />);
  await expect.element(page.getByTitle("Runs on the server hetzner")).toBeVisible();
  const details = page
    .getByTestId("running-agent-detail")
    .elements()
    .map((e) => e.textContent);
  expect(details).toEqual([
    expect.stringMatching(/ · root · running for 3h · hetzner$/),
    expect.stringMatching(/ · api · running for 3h$/),
  ]);
});

test("Open closes Settings and goes to the session", async () => {
  const onClose = vi.fn();
  await twoRunning(onClose);
  await page.getByRole("button", { name: "Open" }).first().click();
  expect(onClose).toHaveBeenCalled();
  await expect.element(page.getByTestId("where")).toHaveTextContent("/sessions/claude-code/ses_1");
});

test("Stop stops that agent alone", async () => {
  await twoRunning();
  await page.getByRole("button", { name: "Stop Update the client" }).click();
  expect(host.stopped).toEqual([["r2", false]]);
  await expect.element(page.getByRole("button", { name: "Stop Update the client" })).toHaveTextContent("Stopping…");
});

test("Stop all asks first, then stops every agent", async () => {
  await twoRunning();
  await page.getByRole("button", { name: "Stop all…" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: "Stop all 2 agents?" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(host.stopped).toEqual([]);

  await page.getByRole("button", { name: "Stop all…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Stop all agents" }).click();
  await expect
    .poll(() => host.stopped)
    .toEqual([
      ["r1", false],
      ["r2", false],
    ]);
});

test("says so when no agent runs", async () => {
  core.answer("sessions", { sessions: [], total: 0 });
  await render(<RunningAgentsSection open onClose={() => {}} />);
  await expect.element(page.getByText("No agents run in the terminal host.")).toBeVisible();
  expect(page.getByRole("button", { name: "Stop all…" }).elements()).toHaveLength(0);
});
