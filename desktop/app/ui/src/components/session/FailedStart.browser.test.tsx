// Starting a run that failed again, as the same kind of session on the same
// host.

import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Run } from "../../api/runtime";
import { cleanup, render } from "../../testing/render";
import { FailedStart } from "./FailedStart";

const started = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("./startRun", () => ({
  startRun: async (request: Record<string, unknown>) => {
    started.push(request);
    return { agent: "claude-code", id: "s-2" };
  },
}));
vi.mock("../../api/runtime", async (real) => {
  const actual = await real<typeof import("../../api/runtime")>();
  const runtime = {
    ...actual.runtime,
    output: async () => "no such model",
    run: async () => ({ task: "Look at the logs", args: ["--model", "opus"] }),
  };
  return { ...actual, runtime };
});

afterEach(() => cleanup());

test("a chat on a server is started again there, as a chat", async () => {
  const run = {
    id: "run_1",
    host: "h_box",
    agent: "claude-code",
    kind: "start",
    folder: "/srv/chats/ses_1",
    state: "ended",
    end_reason: "exited",
    exit_code: 1,
  } as unknown as Run;
  const edits: unknown[] = [];
  const edit = (event: Event) => edits.push((event as CustomEvent).detail);
  window.addEventListener("pinrail:start-agent", edit);
  await render(<FailedStart run={run} chat />);
  await userEvent.click(page.getByRole("button", { name: "Edit and try again" }));
  window.removeEventListener("pinrail:start-agent", edit);
  expect(edits).toEqual([{ chat: true, host: "h_box", agent: "claude-code", task: "Look at the logs" }]);
  await userEvent.click(page.getByRole("button", { name: "Try again" }));
  await expect.poll(() => started.length).toBe(1);
  expect(started[0]).toMatchObject({ chat: true, host: "h_box", args: ["--model", "opus"] });
  expect(started[0]).not.toHaveProperty("folder");
});
