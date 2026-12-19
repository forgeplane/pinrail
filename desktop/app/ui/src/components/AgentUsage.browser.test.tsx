// The agents' limits in the sidebar: the button, its colour, and the
// popover with what each agent tells.
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { AgentUsage as Agent, UsageLimit } from "../api/runtime";
import { ApiError } from "../api/client";
import { cleanup, render } from "../testing/render";
import { AgentUsage } from "./AgentUsage";

const core = vi.hoisted(() => ({ agents: [] as unknown[], asked: [] as boolean[], fails: 0 }));
vi.mock("../api/runtime", async (real) => {
  const actual = await real<typeof import("../api/runtime")>();
  const usage = async (fresh = false) => {
    core.asked.push(fresh);
    if (core.fails-- > 0) throw new ApiError(503, { message: "the terminal host is not connected" });
    return { agents: structuredClone(core.agents), checked_at: new Date().toISOString() };
  };
  return { ...actual, runtime: { ...actual.runtime, usage } };
});

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const limit = (label: string, used_percent: number, fields: Partial<UsageLimit> = {}): UsageLimit => ({
  id: label,
  label,
  scope: null,
  window_minutes: null,
  used_percent,
  resets_at: inHours(5),
  ...fields,
});
const agent = (id: string, name: string, fields: Partial<Agent> = {}): Agent => ({
  agent: id,
  name,
  status: "ok",
  plan: null,
  checked_at: new Date().toISOString(),
  limits: [],
  message: null,
  ...fields,
});

beforeEach(() => {
  core.agents = [];
  core.asked = [];
  core.fails = 0;
});
afterEach(cleanup);

const button = page.getByRole("button", { name: "Agent usage" });
const popover = page.getByRole("dialog", { name: "Agent usage" });
const section = (name: string) => popover.getByRole("region", { name });

test("the popover shows what is left of each limit and when it resets", async () => {
  core.agents = [
    agent("claude-code", "Claude Code", { plan: "Max", limits: [limit("5-hour", 28), limit("Weekly", 88)] }),
    agent("codex", "Codex", { limits: [limit("Weekly", 10)], message: "1 free reset" }),
  ];
  await render(<AgentUsage />);
  // a limit is low, which shows with the popover closed
  await expect.element(button).toHaveClass(/is-low/);
  await button.click();
  await expect.element(section("Claude Code")).toMatchTextContent(/Max.*5-hour72% left5h.*Weekly12% left5h/);
  await expect.element(section("Codex")).toMatchTextContent(/1 free reset.*90% left/);

  await userEvent.keyboard("{Escape}");
  await expect.element(popover).not.toBeInTheDocument();
  await expect.element(button).toHaveFocus();
});

test("an agent without limits says why, and a failed check shows the last ones", async () => {
  core.agents = [
    agent("codex", "Codex", { status: "signed_out", message: "Run `codex login` to see its limits." }),
    agent("grok", "Grok CLI", {
      status: "failed",
      checked_at: inHours(-2),
      limits: [limit("Plan", 40)],
      message: "It did not answer in time.",
    }),
  ];
  await render(<AgentUsage />);
  await button.click();
  await expect.element(section("Codex").getByText("codex login")).toBeVisible();
  await expect.element(section("Grok CLI")).toMatchTextContent(/2h ago.*60% left.*Could not check again/);
});

test("Check again asks the agents again", async () => {
  core.agents = [agent("codex", "Codex", { limits: [limit("Weekly", 10)] })];
  await render(<AgentUsage />);
  await button.click();
  await expect.element(section("Codex")).toMatchTextContent(/Weekly90% left/);
  core.agents = [agent("codex", "Codex", { limits: [limit("Weekly", 100)] })];
  await popover.getByRole("button", { name: "Check again" }).click();
  await expect.element(section("Codex")).toMatchTextContent(/Weekly0% left/);
  expect(core.asked.at(-1)).toBe(true);
  await expect.element(button).toHaveClass(/is-out/);
});

test("with no agent that tells its limits, the popover says so", async () => {
  await render(<AgentUsage />);
  await button.click();
  await expect.element(popover).toMatchTextContent(/None of the agents installed here/);
});

test("limits that cannot be read yet, as while the app starts, show once they can", async () => {
  core.fails = 1;
  core.agents = [agent("codex", "Codex", { limits: [limit("Weekly", 90)] })];
  await render(<AgentUsage />);
  await expect.element(button).toBeVisible();
  // asked again by itself, with the popover closed
  await expect.element(button, { timeout: 5_000 }).toHaveClass(/is-low/);
});

test("limits that cannot be read say why", async () => {
  core.fails = 100;
  await render(<AgentUsage />);
  await button.click();
  await expect.element(popover).toMatchTextContent(/the terminal host is not connected/);
});
