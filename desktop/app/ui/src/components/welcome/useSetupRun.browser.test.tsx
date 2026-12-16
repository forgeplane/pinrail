// The setup's run against a stand-in for the desktop app's commands.
import { act, useEffect } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render } from "../../testing/render";
import { useSetupRun, type SetupPlan } from "./useSetupRun";

// each command waits until the test answers it
const native = vi.hoisted(() => ({ calls: [] as { command: string; answer: (value: unknown) => void }[] }));
vi.mock("../../api/client", async (real) => ({
  ...(await import("../../testing/core")).fakeClient(await real()),
  inTauri: () => true,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (command: string) => new Promise((answer) => native.calls.push({ command, answer })),
}));

afterEach(() => {
  cleanup();
  native.calls = [];
});

const probe: { recheck?: () => void } = {};
const plan: SetupPlan = { agents: [], noAgents: false, plugins: [], notifications: false };

function Run() {
  const { recheck } = useSetupRun(plan);
  useEffect(() => {
    probe.recheck = recheck;
  });
  return null;
}

test("a recheck while the setup runs starts no second run", async () => {
  await render(<Run />, { bare: true });
  // the first command loads the native module first, which can take over
  // the default second while the whole suite runs
  await vi.waitFor(() => expect(native.calls.map((c) => c.command)).toEqual(["cli_status"]), { timeout: 5000 });
  // the window comes back while the command is still being looked at
  await act(async () => probe.recheck!());
  expect(native.calls.map((c) => c.command)).toEqual(["cli_status"]);
});
