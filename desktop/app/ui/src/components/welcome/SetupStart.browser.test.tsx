// The setup's last screen in a browser, where no folder dialog opens.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { StartableAgent } from "../../api/runtime";
import { cleanup, render } from "../../testing/render";
import type { AgentStatus } from "../settings/AgentsSection";
import { SetupStart } from "./SetupStart";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));
vi.mock("../../api/runtime", async (real) => {
  const actual = await real<typeof import("../../api/runtime")>();
  const claude: StartableAgent = {
    id: "claude-code",
    name: "Claude Code",
    program: "claude",
    installed: true,
    version: "2.0.0",
    preferred: true,
  };
  return { ...actual, runtime: { ...actual.runtime, startable: async () => [claude] } };
});
// no agent has worked in a folder yet
vi.mock("./startFolders", () => ({ startFolders: async () => [] }));

afterEach(() => cleanup());

test("a request with no folder in a browser says to choose one in the desktop app", async () => {
  const connected = [{ id: "claude-code", name: "Claude Code" } as AgentStatus];
  const plugins = [{ name: "feedback", usable: true, icon: null }] as never;
  await render(
    <SetupStart connected={connected} plugins={plugins} onMenu={() => {}} onStarted={() => {}} onClose={() => {}} />,
  );
  await userEvent.click(page.getByRole("button", { name: /^Start with: Look at this project/ }));
  await expect.element(page.getByRole("alert")).toHaveTextContent("Choose a folder for the agent in the desktop app.");
});
