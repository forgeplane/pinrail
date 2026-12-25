// Settings › Agents at component level: the arguments each agent gets on
// every start, saved through the core, which says why it refuses a line.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { ApiError } from "../../api/client";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { SettingsDialog } from "./SettingsDialog";
import { AgentsSection, type AgentStatus } from "./AgentsSection";
import { LocalAgentList } from "./hosts/HostAgents";
import type { Host, HostAgent } from "../../api/runtime";

const native = vi.hoisted(() => ({
  agents: [] as unknown[],
  calls: [] as string[],
  refuse: new Map<string, string>(),
}));
vi.mock("../../api/client", async (real) => ({
  ...(await import("../../testing/core")).fakeClient(await real()),
  inTauri: () => true,
}));
// the servers connected now, and the agents found on each
const servers = vi.hoisted(() => ({
  hosts: [] as Host[],
  agents: {} as Record<string, HostAgent[]>,
}));
vi.mock("../../api/runtime", async (real) => ({
  ...(await real<typeof import("../../api/runtime")>()),
  runtime: {
    hosts: async () => servers.hosts,
    hostAgents: async (id: string) => servers.agents[id] ?? [],
    connectHostAgent: async (id: string, agent: string) => {
      servers.agents[id] = servers.agents[id].map((a) => (a.id === agent ? { ...a, state: "connected" as const } : a));
      return servers.agents[id];
    },
    disconnectHostAgent: async (id: string, agent: string) => {
      servers.agents[id] = servers.agents[id].map((a) => (a.id === agent ? { ...a, state: "absent" as const } : a));
      return servers.agents[id];
    },
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args?: { id?: string }) => {
    if (command === "shortcut_state") return null;
    native.calls.push(command);
    const refusal = command === "connect_agent" && args?.id ? native.refuse.get(args.id) : undefined;
    if (refusal) throw refusal;
    return native.agents;
  },
}));

afterEach(() => {
  cleanup();
  core.reset();
  native.calls = [];
  native.refuse.clear();
  servers.hosts = [];
  servers.agents = {};
});

const agent = (fields: Partial<AgentStatus>): AgentStatus => ({
  id: "claude-code",
  name: "Claude Code",
  found: true,
  skill: "/Users/you/.claude/skills/pinrail/SKILL.md",
  state: "connected",
  skill_state: "connected",
  integration: { kind: "hooks", file: "/Users/you/.claude/settings.json", state: "current" },
  starts: true,
  skips_checks: null,
  args_example: "--model opus",
  ...fields,
});

/** The section, with these agents and the arguments the settings hold. */
async function open(agents: AgentStatus[], args: Record<string, string> = {}) {
  native.agents = agents;
  core.answer("settings", {
    appearance: { theme: "system" },
    sidebar: { open: true },
    notifications: { enabled: true, paused_until: null, sound: true, muted_plugins: [] },
    shortcut: { global: "", global_opens: "oldest" },
    plugins: {},
    port: 4747,
    agents: { auto_update: true, args },
  });
  await render(<AgentsSection open />);
}

const field = () => page.getByRole("textbox", { name: "Claude Code's arguments" });
/** Opens Claude Code's settings with More. */
const more = () => userEvent.click(page.getByRole("button", { name: "Claude Code's settings" }));

test("picking the same agent arguments again reopens a collapsed card", async () => {
  native.agents = [agent({})];
  await render(<SettingsDialog open section="agents" onSection={() => {}} onClose={() => {}} />);
  await page.getByRole("searchbox", { name: "Search settings" }).fill("claude arguments");
  const result = page.getByRole("button", { name: /Claude Code\s*Arguments/ });
  await result.click();
  await expect.element(field()).toBeVisible();
  await more();
  await expect.element(field()).not.toBeInTheDocument();
  await result.click();
  await expect.element(field()).toBeVisible();
  expect(field().element().closest(".setting-found")?.getAttribute("data-setting")).toBe("args:claude-code");
});

test("an agent's arguments are saved through the core when the person presses Enter", async () => {
  core.answer("patchSettings", {});
  await open([agent({})]);
  await more();
  // the example is the agent's own
  await expect.element(field()).toHaveAttribute("placeholder", "Such as --model opus");
  const looked = native.calls.filter((c) => c === "agents_status").length;
  await userEvent.fill(field(), "  --model opus ");
  await userEvent.keyboard("{Enter}");
  await expect
    .poll(() => core.calls("patchSettings").at(-1))
    .toEqual([{ agents: { args: { "claude-code": "--model opus" } } }]);
  // the agents are looked at again, for what the arguments say
  await expect.poll(() => native.calls.filter((c) => c === "agents_status").length).toBeGreaterThan(looked);
});

test("clearing the line clears the agent's arguments", async () => {
  core.answer("patchSettings", {});
  await open([agent({})], { "claude-code": "--model opus" });
  await more();
  await expect.element(field()).toHaveValue("--model opus");
  await userEvent.clear(field());
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => core.calls("patchSettings").at(-1)).toEqual([{ agents: { args: { "claude-code": null } } }]);
});

test("a line the core refuses says why, and Esc puts back the saved one", async () => {
  core.answer("patchSettings", () => {
    throw new ApiError(422, {
      violations: [
        {
          path: "/agents/args/claude-code",
          message: "gives --session-id, which Pinrail sets itself to name or resume the session",
        },
      ],
    });
  });
  await open([agent({})], { "claude-code": "--model opus" });
  await more();
  await userEvent.fill(field(), "--session-id abc");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "Pinrail did not save this line. It gives --session-id, which Pinrail sets itself to name or resume the session.",
    );
  await userEvent.click(field());
  await userEvent.keyboard("{Escape}");
  await expect.element(field()).toHaveValue("--model opus");
  await expect.element(page.getByRole("alert")).not.toBeInTheDocument();
});

test("arguments that turn the agent's checks off show on the closed card, and warn in its settings", async () => {
  await open([agent({ skips_checks: "--dangerously-skip-permissions" })], {
    "claude-code": "--dangerously-skip-permissions",
  });
  await expect.element(page.getByText("Permission checks off")).toBeVisible();
  await more();
  await expect
    .element(
      page.getByText(
        "With --dangerously-skip-permissions, Claude Code does not ask before it runs commands or changes files.",
      ),
    )
    .toBeVisible();
});

test("an agent Pinrail does not start has no settings, and one not connected has none yet", async () => {
  await open([
    agent({ id: "kiro", name: "Kiro CLI", skill: "/Users/you/.kiro/skills/pinrail/SKILL.md", starts: false }),
    agent({
      id: "codex",
      name: "Codex",
      state: "absent",
      skill_state: "absent",
      skill: "/Users/you/.codex/skills/pinrail/SKILL.md",
    }),
  ]);
  await expect.element(page.getByTestId("agent-kiro")).toBeVisible();
  expect(page.getByRole("button", { name: /settings$/ }).elements()).toHaveLength(0);
  // Disconnect is a button, as Connect is
  await expect.element(page.getByTestId("agent-kiro").getByRole("button", { name: "Disconnect" })).toBeVisible();
  await expect.element(page.getByTestId("agent-codex").getByRole("button", { name: "Connect" })).toBeVisible();
});

test("Update all shows the error of every agent it could not update", async () => {
  const outdated = (id: string, name: string) => agent({ id, name, state: "outdated", skill_state: "outdated" });
  await open([outdated("claude-code", "Claude Code"), outdated("codex", "Codex"), outdated("opencode", "OpenCode")]);
  native.refuse.set("claude-code", "The skill folder is read-only.");
  native.refuse.set("codex", "The hooks file is not valid JSON.");
  await userEvent.click(page.getByRole("button", { name: "Update all 3" }));
  await expect.element(page.getByText("The hooks file is not valid JSON.")).toBeVisible();
  await expect.element(page.getByText("The skill folder is read-only.")).toBeVisible();
});

/** A server connected now, with these agents found on it. */
function server(id: string, name: string, agents: [string, string, HostAgent["state"]][]) {
  servers.hosts.push({
    id,
    name,
    kind: "ssh",
    target: `me@${name}`,
    created_at: "2026-12-15T00:00:00Z",
    last_seen_at: null,
    link: { enabled: true, state: "logged_in", connection: { enabled: true, state: "ready" } },
  });
  servers.agents[id] = agents.map(([agent, agentName, state]) => ({
    id: agent,
    name: agentName,
    found: true,
    skill: `~/.${agent}/skills/pinrail/SKILL.md`,
    state,
  }));
}

test("an agent lists the servers it is on, and a server's menu updates it there", async () => {
  server("h_box", "box", [["claude-code", "Claude Code", "outdated"]]);
  server("h_lab", "lab", [["claude-code", "Claude Code", "connected"]]);
  await open([agent({})]);
  const on = page.getByTestId("agent-servers-claude-code");
  await expect.element(on.getByRole("button", { name: "lab, connected" })).toBeVisible();
  await on.getByRole("button", { name: "box, update available" }).click();
  await page.getByRole("menuitem", { name: "Update" }).click();
  await expect.element(on.getByRole("button", { name: "box, connected" })).toBeVisible();
  expect(servers.agents.h_box[0].state).toBe("connected");

  await on.getByRole("button", { name: "lab, connected" }).click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect.element(on.getByRole("button", { name: "lab, not connected" })).toBeVisible();
});

test("Update all updates the agents here and on every server", async () => {
  server("h_box", "box", [["codex", "Codex", "outdated"]]);
  await open([
    agent({ state: "outdated", skill_state: "outdated" }),
    agent({ id: "codex", name: "Codex", found: false, state: "absent" }),
  ]);
  await userEvent.click(page.getByRole("button", { name: "Update all 2" }));
  await expect.element(page.getByRole("button", { name: "box, connected" })).toBeVisible();
  expect(native.calls).toContain("connect_agent");
  expect(servers.agents.h_box[0].state).toBe("connected");
});

test("an agent found only on servers is listed apart from those not found", async () => {
  server("h_box", "box", [["codex", "Codex", "absent"]]);
  await open([agent({}), agent({ id: "codex", name: "Codex", found: false, state: "absent" })]);
  const group = page.getByTestId("agent-group-Only on remote hosts");
  await expect.element(group.getByText("Codex", { exact: true })).toBeVisible();
  await group.getByRole("button", { name: "box, not connected" }).click();
  await page.getByRole("menuitem", { name: "Connect" }).click();
  await expect.element(group.getByRole("button", { name: "box, connected" })).toBeVisible();
  await expect.element(page.getByTestId("agent-group-Not found")).not.toBeInTheDocument();
});

test("this computer's page in Hosts groups its agents by whether they are connected", async () => {
  native.agents = [
    agent({}),
    agent({ id: "opencode", name: "OpenCode", state: "absent" }),
    agent({ id: "codex", name: "Codex" }),
    agent({ id: "gemini", name: "Gemini CLI", found: false }),
  ];
  await render(<LocalAgentList />);
  const group = (label: string) => page.getByRole("list", { name: label });
  await expect.element(group("Connected").getByText("Claude Code", { exact: true })).toBeVisible();
  await expect.element(group("Connected").getByText("Codex", { exact: true })).toBeVisible();
  await expect.element(group("Not connected").getByText("OpenCode", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Gemini CLI")).not.toBeInTheDocument();
  await expect.element(page.getByRole("list", { name: "Update available" })).not.toBeInTheDocument();
});
