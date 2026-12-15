// Settings › Hosts against a fake runtime: the hosts are listed with their
// states, a host is added from the SSH config or a typed destination, and
// renamed and removed.
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { Host, SshConfigHost } from "../../api/runtime";
import { cleanup, render } from "../../testing/render";
import { HostsSection, defaultName } from "./HostsSection";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

const local: Host = {
  id: "local",
  name: "This computer",
  kind: "local",
  target: null,
  created_at: "2026-11-14T00:00:00Z",
  last_seen_at: null,
  link: { enabled: true, state: "ready" },
};

const fake = vi.hoisted(() => ({
  hosts: [] as Host[],
  config: [] as SshConfigHost[],
  added: [] as [string, string | undefined][],
  refuseRemove: null as string | null,
}));

vi.mock("../../api/runtime", async (real) => {
  const actual = await real<typeof import("../../api/runtime")>();
  const { ApiError } = await import("../../api/client");
  const server = (id: string, name: string, target: string): Host => ({
    id,
    name,
    kind: "ssh",
    target,
    created_at: "2026-12-15T00:00:00Z",
    last_seen_at: null,
    link: { enabled: false, state: "not_connected" },
  });
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      hosts: async () => fake.hosts,
      sshConfigHosts: async () => fake.config,
      addHost: async (target: string, name?: string) => {
        fake.added.push([target, name]);
        const host = server(`h_${fake.hosts.length}`, name ?? target, target);
        fake.hosts = [...fake.hosts, host];
        return host;
      },
      renameHost: async (id: string, name: string) => {
        if (fake.hosts.some((h) => h.id !== id && h.name === name)) {
          throw new ApiError(422, {
            error: "invalid",
            violations: [{ path: "name", message: `Another host is called ${name}.` }],
          });
        }
        fake.hosts = fake.hosts.map((h) => (h.id === id ? { ...h, name } : h));
        return fake.hosts.find((h) => h.id === id)!;
      },
      removeHost: async (id: string) => {
        if (fake.refuseRemove) throw new ApiError(409, { error: "conflict", message: fake.refuseRemove });
        fake.hosts = fake.hosts.filter((h) => h.id !== id);
      },
    },
  };
});

afterEach(() => {
  fake.hosts = [];
  fake.config = [];
  fake.added = [];
  fake.refuseRemove = null;
  cleanup();
});

const box: Host = {
  ...local,
  id: "h_box",
  name: "box",
  kind: "ssh",
  target: "root@204.168.232.241",
  link: { enabled: false, state: "not_connected" },
};

test("lists this computer first, then each server with its destination and state", async () => {
  fake.hosts = [local, box];
  await render(<HostsSection open />);
  await expect.element(page.getByText("This computer")).toBeVisible();
  await expect.element(page.getByText("Connected", { exact: true })).toBeVisible();
  await expect.element(page.getByText("root@204.168.232.241")).toBeVisible();
  await expect.element(page.getByText("Not connected")).toBeVisible();
  // this computer cannot be renamed or removed
  expect(page.getByRole("button", { name: /^Remove/ }).elements()).toHaveLength(1);
});

test("with no server, the card says what Add a host does", async () => {
  fake.hosts = [local];
  await render(<HostsSection open />);
  await expect.element(page.getByText("No servers yet.", { exact: false })).toBeVisible();
});

test("adds a host picked from the SSH config, named after its alias", async () => {
  fake.hosts = [local, box];
  fake.config = [
    { alias: "box", hostname: "204.168.232.241", user: "root", port: null, added: true },
    { alias: "lab", hostname: "lab.example.com", user: "p", port: null, added: false },
  ];
  await render(<HostsSection open />);
  await page.getByRole("button", { name: "Add a host" }).click();
  const dialog = page.getByRole("dialog");
  // a host already added cannot be picked again
  await expect.element(dialog.getByRole("radio").first()).toBeDisabled();
  await dialog.getByText("lab", { exact: true }).click();
  await expect.element(dialog.getByLabelText("Name")).toHaveValue("lab");
  await dialog.getByRole("button", { name: "Add host" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(fake.added).toEqual([["lab", "lab"]]);
  await expect.element(page.getByRole("button", { name: "Remove lab" })).toBeVisible();
});

test("a typed destination names the host until the person types a name", async () => {
  fake.hosts = [local];
  await render(<HostsSection open />);
  await page.getByRole("button", { name: "Add a host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabelText("Destination").fill("deploy@10.0.0.7:2222");
  await expect.element(dialog.getByLabelText("Name")).toHaveValue("10.0.0.7");
  await dialog.getByLabelText("Name").fill("staging");
  await dialog.getByLabelText("Destination").fill("deploy@stage.example.com");
  await expect.element(dialog.getByLabelText("Name")).toHaveValue("staging");
  await dialog.getByRole("button", { name: "Add host" }).click();
  await expect.poll(() => fake.added).toEqual([["deploy@stage.example.com", "staging"]]);
});

test("renames a host, and shows why a name is refused", async () => {
  fake.hosts = [local, box, { ...box, id: "h_lab", name: "lab", target: "lab" }];
  await render(<HostsSection open />);
  await page.getByRole("button", { name: "Rename box" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabelText("Name").fill("lab");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect.element(dialog.getByText("Another host is called lab.")).toBeVisible();
  await dialog.getByLabelText("Name").fill("build");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect.element(page.getByRole("button", { name: "Remove build" })).toBeVisible();
});

test("Remove asks first, and says why a host with agents running stays", async () => {
  fake.hosts = [local, box];
  fake.refuseRemove = "An agent still runs on this host. Stop it before removing the host.";
  await render(<HostsSection open />);
  await page.getByRole("button", { name: "Remove box" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: "Remove box?" })).toBeVisible();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect.element(dialog.getByText("An agent still runs on this host.", { exact: false })).toBeVisible();

  fake.refuseRemove = null;
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(page.getByText("No servers yet.", { exact: false })).toBeVisible();
});

test("a destination's default name is its address or first label", () => {
  expect(defaultName("box")).toBe("box");
  expect(defaultName("p@box.example.com")).toBe("box");
  expect(defaultName("deploy@10.0.0.7:2222")).toBe("10.0.0.7");
  expect(defaultName("ssh://p@box:22/")).toBe("box");
  expect(defaultName("p@[::1]:2222")).toBe("::1");
  expect(defaultName("p@fe80::1")).toBe("fe80::1");
});
