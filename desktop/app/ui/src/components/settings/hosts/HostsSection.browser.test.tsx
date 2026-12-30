// Settings › Hosts against a fake runtime: the hosts are listed with their
// states and their problems, a host is added from the SSH config or a typed
// destination, or paired with a code, renamed and removed, and a server's
// agents are connected.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  Host,
  HostAgent,
  HostDevice,
  HostDirect,
  HostPairing,
  Run,
  Shell,
  SshConfigHost,
} from "../../../api/runtime";
import { core } from "../../../testing/core";
import { cleanup, render } from "../../../testing/render";
import { openHostPage } from "../../../lib/hosts";
import { defaultName, typedNetwork } from "./format";
import { HostsSection } from "./HostsSection";

vi.mock("../../terminal/TerminalPane", () => ({
  TerminalPane: ({ terminal }: { terminal: string }) => <output data-testid="login-terminal">{terminal}</output>,
  terminalPool: () => null,
}));
vi.mock("../../../api/client", async (real) => (await import("../../../testing/core")).fakeClient(await real()));

/** Selects a host in the list, which shows its page beside it. */
const openHost = (name: string) =>
  page.getByRole("navigation", { name: "Hosts" }).getByRole("button", { name, exact: true }).click();

/** Picks an action from the menu of a server's page. */
const pick = async (host: string, action: string) => {
  await page.getByRole("button", { name: `More actions for ${host}` }).click();
  await page.getByRole("menuitem", { name: action }).click();
};

const openRoute = () => page.getByRole("button", { name: "Change the route" }).click();
const manageDevices = () => page.getByRole("button", { name: "Manage the paired devices" }).click();

const onLeave = vi.fn();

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
  takenOver: [] as string[],
  config: [] as SshConfigHost[],
  // what checking a destination before adding it finds, logged in if unset
  tries: {} as Record<string, { state: "logged_in" | "login_needed" | "unreachable"; message?: string }>,
  added: [] as [string, string | undefined][],
  refuseRemove: null as string | null,
  /** the state a check finds, by target */
  checks: {} as Record<string, Host["link"]>,
  /** while set, a check waits for it */
  holdCheck: null as Promise<void> | null,
  failCheck: false,
  /** the hosts whose check ended, in order */
  checked: [] as string[],
  logins: [] as string[],
  stoppedLogins: [] as string[],
  installs: [] as string[],
  /** why an install fails, if it does */
  refuseInstall: null as string | null,
  /** while set, an install waits for it */
  holdInstall: null as Promise<void> | null,
  uninstalls: [] as string[],
  /** why an uninstall fails, if it does */
  refuseUninstall: null as string | null,
  runs: [] as Run[],
  /** the runs asked to stop, with whether it was forced */
  stopped: [] as [string, boolean][],
  failStop: false,
  shells: [] as Shell[],
  closed: [] as string[],
  failClose: false,
  /** the agents on each server, by host id */
  agents: {} as Record<string, HostAgent[]>,
  /** the devices paired with each server, by host id */
  devices: {} as Record<string, HostDevice[]>,
  /** whether a removed device waits for the server to connect */
  devicesWait: false,
  /** each server's direct connection */
  direct: {} as Record<string, HostDirect>,
  /** the pairings started by code, as link and name */
  pairings: [] as [string, string | undefined][],
  /** why starting a pairing fails, if it does */
  refusePairing: null as string | null,
  /** how the next pairing ends, once it is released */
  pairingEnds: null as HostPairing | null,
  /** while set, a pairing waits for it */
  holdPairing: null as Promise<void> | null,
  /** the command a removed server that could not be reached gives */
  unpairCommand: null as string | null,
  /** while set, starting a pairing waits for it */
  holdStart: null as Promise<void> | null,
  /** why following a pairing fails, if it does */
  failPolling: null as string | null,
  cancelledPairings: [] as string[],
  reconnected: [] as string[],
}));

vi.mock("../../../api/runtime", async (real) => {
  const actual = await real<typeof import("../../../api/runtime")>();
  const { ApiError } = await import("../../../api/client");
  const server = (id: string, name: string, target: string): Host => ({
    id,
    name,
    kind: "ssh",
    target,
    created_at: "2026-12-15T00:00:00Z",
    last_seen_at: null,
    link: { enabled: true, state: "checking" },
  });
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      hosts: async () => fake.hosts,
      sshConfigHosts: async () => fake.config,
      tryHost: async (target: string) =>
        fake.tries[target] ??
        (fake.checks[target]?.state === "login_needed" ? { state: "login_needed" } : { state: "logged_in" }),
      addHost: async (target: string, name?: string) => {
        fake.added.push([target, name]);
        const host = server(`h_${fake.hosts.length}`, name ?? defaultName(target), target);
        fake.hosts = [...fake.hosts, host];
        return host;
      },
      startHostPairing: async (link: string, name?: string) => {
        if (fake.refusePairing) {
          throw new ApiError(422, { error: "invalid", violations: [{ path: "link", message: fake.refusePairing }] });
        }
        if (fake.holdStart) await fake.holdStart;
        fake.pairings.push([link, name]);
        return { id: `hp_${fake.pairings.length}`, code: "123 456", address: "100.90.142.95" };
      },
      hostPairing: async (): Promise<HostPairing> => {
        if (fake.holdPairing) await fake.holdPairing;
        if (fake.failPolling) throw new ApiError(500, { error: "internal", message: fake.failPolling });
        // as the core does, a pairing that still waits answers after a while
        if (!fake.pairingEnds) await new Promise((resolve) => setTimeout(resolve, 50));
        const end = fake.pairingEnds ?? { state: "waiting", code: "123 456" };
        if (end.state === "paired") fake.hosts = [...fake.hosts, end.host];
        return end;
      },
      cancelHostPairing: async (id: string) => void fake.cancelledPairings.push(id),
      reconnectHost: async (id: string) => {
        fake.reconnected.push(id);
        return fake.hosts.find((h) => h.id === id);
      },
      pairHostAgain: async (id: string) => {
        fake.hosts = fake.hosts.map((h) => (h.id === id ? { ...h, unpaired: false } : h));
        return fake.hosts.find((h) => h.id === id);
      },
      takeOverHost: async (id: string) => {
        fake.takenOver.push(id);
        const taken = id === local.id ? local : pi;
        fake.hosts = fake.hosts.map((h) => (h.id === id ? taken : h));
        return taken;
      },
      setHostIcon: async (id: string, icon: string | null) => {
        fake.hosts = fake.hosts.map((h) => (h.id === id ? { ...h, icon } : h));
        return fake.hosts.find((h) => h.id === id)!;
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
      checkHost: async (id: string) => {
        if (fake.holdCheck) await fake.holdCheck;
        if (fake.failCheck) throw new ApiError(502, { error: "unavailable", message: "The check failed." });
        fake.hosts = fake.hosts.map((h) =>
          h.id === id ? { ...h, link: fake.checks[h.target ?? ""] ?? { enabled: true, state: "logged_in" } } : h,
        );
        fake.checked.push(id);
        return fake.hosts.find((h) => h.id === id)!;
      },
      loginHost: async (id: string) => {
        fake.logins.push(id);
        return { terminal: "local:t_login" };
      },
      stopLogin: async (id: string) => void fake.stoppedLogins.push(id),
      installHost: async (id: string) => {
        fake.installs.push(id);
        if (fake.holdInstall) await fake.holdInstall;
        if (fake.refuseInstall) throw new ApiError(502, { error: "unavailable", message: fake.refuseInstall });
        fake.hosts = fake.hosts.map((h) =>
          h.id === id && h.link.probe
            ? { ...h, link: { ...h.link, install: "current", probe: { ...h.link.probe, host_version: "0.7.0" } } }
            : h,
        );
        return { ...fake.hosts.find((h) => h.id === id)!, linked: true };
      },
      uninstallHost: async (id: string) => {
        fake.uninstalls.push(id);
        if (fake.refuseUninstall) throw new ApiError(409, { error: "conflict", message: fake.refuseUninstall });
        fake.hosts = fake.hosts.map((h) =>
          h.id === id && h.link.probe
            ? {
                ...h,
                link: {
                  ...h.link,
                  install: "needed" as const,
                  connection: undefined,
                  probe: { ...h.link.probe, host_version: null },
                },
              }
            : h,
        );
        return fake.hosts.find((h) => h.id === id)!;
      },
      runs: async () => ({ runs: fake.runs }),
      stop: async (id: string, force = false) => {
        fake.stopped.push([id, force]);
        if (fake.failStop) throw new Error("The host did not answer.");
      },
      shells: async () => fake.shells,
      closeShell: async (terminal: string) => {
        if (fake.failClose) throw new ApiError(502, { error: "host", message: "The host did not answer." });
        fake.closed.push(terminal);
        fake.shells = fake.shells.filter((s) => s.terminal !== terminal);
      },
      hostAgents: async (id: string) => fake.agents[id] ?? [],
      connectHostAgent: async (id: string, agent: string) => {
        fake.agents[id] = fake.agents[id].map((a) => (a.id === agent ? { ...a, state: "connected" as const } : a));
        return fake.agents[id];
      },
      disconnectHostAgent: async (id: string, agent: string) => {
        fake.agents[id] = fake.agents[id].map((a) => (a.id === agent ? { ...a, state: "absent" as const } : a));
        return fake.agents[id];
      },
      hostDevices: async (id: string) => fake.devices[id] ?? [],
      removeHostDevice: async (id: string, key: string) => {
        fake.devices[id] = fake.devices[id].flatMap((d) =>
          d.key !== key ? [d] : fake.devicesWait ? [{ ...d, removing: true }] : [],
        );
        return fake.devices[id];
      },
      hostDirect: async (id: string) => fake.direct[id] ?? { addresses: [], direct: null },
      setHostDirect: async (id: string, addresses: string[], port?: number) => {
        fake.direct[id] = { ...fake.direct[id], direct: { addresses, port: port ?? 47620 } };
        return fake.direct[id];
      },
      stopHostDirect: async (id: string) => {
        fake.direct[id] = { ...fake.direct[id], direct: null };
        return fake.direct[id];
      },
      removeHost: async (id: string) => {
        if (fake.refuseRemove) throw new ApiError(409, { error: "conflict", message: fake.refuseRemove });
        fake.hosts = fake.hosts.filter((h) => h.id !== id);
        return fake.unpairCommand ? { unpair_command: fake.unpairCommand } : undefined;
      },
    },
  };
});

afterEach(() => {
  onLeave.mockClear();
  fake.hosts = [];
  fake.config = [];
  fake.tries = {};
  fake.added = [];
  fake.refuseRemove = null;
  fake.checks = {};
  fake.holdCheck = null;
  fake.logins = [];
  fake.stoppedLogins = [];
  fake.installs = [];
  fake.takenOver = [];
  fake.refuseInstall = null;
  fake.holdInstall = null;
  fake.uninstalls = [];
  fake.refuseUninstall = null;
  fake.runs = [];
  fake.stopped = [];
  fake.failStop = false;
  fake.shells = [];
  fake.closed = [];
  fake.failClose = false;
  fake.agents = {};
  fake.devices = {};
  fake.devicesWait = false;
  fake.direct = {};
  fake.pairings = [];
  fake.refusePairing = null;
  fake.pairingEnds = null;
  fake.holdPairing = null;
  fake.holdStart = null;
  fake.unpairCommand = null;
  fake.failPolling = null;
  fake.cancelledPairings = [];
  fake.reconnected = [];
  fake.failCheck = false;
  fake.checked = [];
  cleanup();
});

const box: Host = {
  ...local,
  id: "h_box",
  name: "box",
  kind: "ssh",
  target: "root@204.168.232.241",
  link: { enabled: true, state: "logged_in" },
};

test("lists this computer first, then each server with its state, and shows the first server", async () => {
  fake.hosts = [local, box];
  await render(<HostsSection open onLeave={onLeave} />);
  const list = page.getByRole("navigation", { name: "Hosts" });
  await expect.element(list.getByRole("button").first()).toHaveAccessibleName("This computer");
  await expect.element(page.getByTestId("host-h_box").getByText("Checking…")).toBeVisible();
  // the first server shows its page beside the list
  await expect.element(page.getByTestId("host-page-h_box").getByText("root@204.168.232.241")).toBeVisible();
});

test("with no server, this computer shows its page, with the two ways to add one", async () => {
  fake.hosts = [local];
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByTestId("host-local")).toBeVisible();
  await expect
    .element(page.getByTestId("host-page-local").getByRole("heading", { name: "This computer" }))
    .toBeVisible();
  await expect.element(page.getByText("A host you reach with SSH")).toBeVisible();
  await page.getByRole("button", { name: "Pair with a code" }).click();
  await expect.element(page.getByRole("dialog").getByLabelText("Pairing link")).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Add with SSH" }).click();
  await expect.element(page.getByRole("dialog").getByLabelText("Destination")).toBeVisible();
});

test("with no server, a host from the SSH config is added with one click", async () => {
  fake.hosts = [local];
  fake.config = [
    { alias: "box", hostname: "204.168.232.241", user: "root", port: null, added: false },
    { alias: "old", hostname: null, user: null, port: null, added: true },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  const config = page.getByTestId("hosts-config");
  await expect.element(config.getByText("old", { exact: true })).not.toBeInTheDocument();
  await config.getByRole("button", { name: "Add box" }).click();
  await expect.element(page.getByTestId("host-page-h_1")).toBeVisible();
  expect(fake.added).toEqual([["box", undefined]]);
});

test("adds a host picked from the SSH config, and opens its page", async () => {
  fake.hosts = [local, box];
  fake.config = [
    { alias: "box", hostname: "204.168.232.241", user: "root", port: null, added: true },
    { alias: "lab", hostname: "lab.example.com", user: "p", port: null, added: false },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  const config = dialog.getByRole("listbox", { name: "From ~/.ssh/config" });
  // a host already added cannot be picked again
  await expect.element(config.getByRole("option", { name: /^box/ })).toBeDisabled();
  await config.getByRole("option", { name: /^lab/ }).click();
  await expect.element(dialog.getByLabelText("Destination")).toHaveValue("lab");
  await dialog.getByRole("button", { name: "Add host" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(fake.added).toEqual([["lab", undefined]]);
  // a key logged in: no login opens
  expect(fake.logins).toEqual([]);
  await expect.element(page.getByTestId("host-page-h_2")).toBeVisible();
});

test("the SSH config hosts follow what is typed, and a pairing link opens Pair with a code", async () => {
  fake.hosts = [local];
  fake.config = [
    { alias: "box", hostname: "204.168.232.241", user: "root", port: null, added: false },
    { alias: "lab", hostname: "lab.example.com", user: "p", port: null, added: false },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabelText("Destination").fill("la");
  await expect.element(dialog.getByRole("option", { name: /^lab/ })).toBeVisible();
  await expect.element(dialog.getByRole("option", { name: /^box/ })).not.toBeInTheDocument();
  await dialog.getByLabelText("Destination").fill(LINK);
  await expect.element(dialog.getByLabelText("Pairing link")).toHaveValue(LINK);
  await expect.element(dialog.getByLabelText("Name")).toHaveValue("");
});

test("a server that cannot be reached is not added until Add it anyway", async () => {
  fake.hosts = [local];
  fake.tries["p@pi"] = { state: "unreachable", message: "ssh: connect to host pi port 22: Connection refused" };
  fake.checks["p@pi"] = refused as Host["link"];
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabelText("Destination").fill("p@pi");
  await dialog.getByRole("button", { name: "Add host" }).click();
  await expect.element(dialog.getByText("ssh: connect to host pi port 22: Connection refused")).toBeVisible();
  await expect.element(dialog.getByText("Pinrail cannot reach p@pi")).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Check again" })).toBeVisible();
  expect(fake.added).toEqual([]);

  await dialog.getByRole("button", { name: "Add it anyway" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(fake.added).toEqual([["p@pi", undefined]]);
  await expect.element(page.getByRole("button", { name: "Try pi again" })).toBeVisible();
  expect(fake.logins).toEqual([]);
});

test("renames a host, and shows why a name is refused", async () => {
  fake.hosts = [local, box, { ...box, id: "h_lab", name: "lab", target: "lab" }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await pick("box", "Rename");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabelText("Name").fill("lab");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect.element(dialog.getByText("Another host is called lab.")).toBeVisible();
  await dialog.getByLabelText("Name").fill("build");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect.element(page.getByRole("heading", { name: "build" })).toBeVisible();
});

test("Remove asks first, and says why a host with agents running stays", async () => {
  fake.hosts = [local, box];
  fake.refuseRemove = "An agent still runs on this host. Stop it before removing the host.";
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await pick("box", "Remove from Pinrail…");
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: "Remove box?" })).toBeVisible();
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect.element(dialog.getByText("An agent still runs on this host.", { exact: false })).toBeVisible();

  fake.refuseRemove = null;
  await dialog.getByRole("button", { name: "Remove" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(page.getByText("A host you reach with SSH")).toBeVisible();
});

test("a destination's default name is its address or first label", () => {
  expect(defaultName("box")).toBe("box");
  expect(defaultName("p@box.example.com")).toBe("box");
  expect(defaultName("deploy@10.0.0.7:2222")).toBe("10.0.0.7");
  expect(defaultName("ssh://p@box:22/")).toBe("box");
  expect(defaultName("p@[::1]:2222")).toBe("::1");
  expect(defaultName("p@fe80::1")).toBe("fe80::1");
});

const passwordBox: Host = {
  ...box,
  link: {
    enabled: true,
    state: "login_needed",
    message: "root@204.168.232.241: Permission denied (publickey,password).",
    next_try_in: 118,
  },
};

test("a server that needs a login says why in short, when it is tried again, and offers Log in", async () => {
  fake.hosts = [
    local,
    passwordBox,
    {
      ...box,
      id: "h_pi",
      name: "pi",
      link: {
        enabled: true,
        state: "unreachable",
        message: "ssh: connect to host pi port 22: Connection refused",
        next_try_in: 40,
      },
    },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  // the first server with a problem shows its page
  const boxRow = page.getByTestId("host-page-h_box");
  await expect.element(boxRow.getByText("Log in needed")).toBeVisible();
  await expect.element(boxRow.getByText("Permission denied (publickey,password).", { exact: false })).toBeVisible();
  await expect.element(page.getByTestId("host-h_pi").getByText("Unreachable")).toBeVisible();
  await openHost("pi");
  const piRow = page.getByTestId("host-page-h_pi");
  await expect.element(piRow.getByText("pi cannot be reached")).toBeVisible();
  // that it tries again, without a time that changes every second
  await expect.element(piRow.getByText("Pinrail also tries again on its own.")).toBeVisible();
  await expect.element(piRow.getByText("ssh: connect to host pi port 22: Connection refused")).toBeVisible();
  await openHost("box");
  await page.getByRole("button", { name: "Log in to box" }).click();
  // on the server's page, in place of the problem
  const login = boxRow.getByRole("group", { name: "Log in to box" });
  await expect.element(login).toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Log in to box" })).not.toBeInTheDocument();
  await expect.element(page.getByTestId("login-terminal")).toHaveTextContent("local:t_login");
  expect(fake.logins).toEqual(["h_box"]);

  // cancelling it stops the login
  await login.getByRole("button", { name: "Cancel" }).click();
  await expect.element(login).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Log in to box" })).toBeVisible();
  await expect.poll(() => fake.stoppedLogins).toEqual(["h_box"]);

  // and so does leaving the section
  await page.getByRole("button", { name: "Log in to box" }).click();
  await expect.element(page.getByTestId("login-terminal")).toBeVisible();
  await cleanup();
  await expect.poll(() => fake.stoppedLogins).toEqual(["h_box", "h_box"]);
});

test("a server that needs an SSH key says what to do, and offers no login", async () => {
  fake.hosts = [local];
  fake.checks["p@pw"] = { ...passwordBox.link, needs_key: true };
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  await page.getByRole("dialog").getByLabelText("Destination").fill("p@pw");
  await page.getByRole("dialog").getByRole("button", { name: "Add host" }).click();
  await expect.element(page.getByText("pw needs an SSH key")).toBeVisible();
  await expect.element(page.getByText("Add your public key to", { exact: false })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Log in to pw" })).not.toBeInTheDocument();
  expect(fake.logins).toEqual([]);
  await page.getByRole("button", { name: "Try pw again" }).click();
  await expect.poll(() => fake.checked.length).toBe(2);
});

test("a login that finds that the server needs a key closes and says so", async () => {
  fake.hosts = [
    local,
    { ...box, link: { enabled: true, state: "login_needed", message: "Host key verification failed." } },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Log in to box" }).click();
  await expect.element(page.getByTestId("login-terminal")).toBeVisible();
  fake.hosts = [local, { ...box, link: { ...passwordBox.link, needs_key: true } }];
  await expect.element(page.getByTestId("login-terminal")).not.toBeInTheDocument();
  await expect.element(page.getByText("box needs an SSH key")).toBeVisible();
});

const refused = { enabled: true, state: "unreachable", message: "ssh: connect to host pi port 22: Connection refused" };

test("an unreachable server offers Try again, which checks it at once, and no login", async () => {
  fake.hosts = [local, { ...box, link: refused as Host["link"] }];
  let finish = () => {};
  fake.holdCheck = new Promise((resolve) => (finish = resolve));
  await render(<HostsSection open onLeave={onLeave} />);
  const again = page.getByRole("button", { name: "Try box again" });
  await expect.element(again).toHaveTextContent("Try again");
  await expect.element(page.getByRole("button", { name: "Log in to box" })).not.toBeInTheDocument();
  await again.click();
  await expect.element(again).toHaveTextContent("Trying…");
  await expect.element(again).toBeDisabled();
  finish();
  await expect.element(page.getByText("Checking…")).toBeVisible();
  await expect.element(again).not.toBeInTheDocument();
});

test("a server that Try again cannot reach either says so", async () => {
  fake.hosts = [local, { ...box, link: refused as Host["link"] }];
  fake.checks[box.target!] = refused as Host["link"];
  await render(<HostsSection open onLeave={onLeave} />);
  const again = page.getByRole("button", { name: "Try box again" });
  await expect.element(page.getByText("box cannot be reached")).toBeVisible();
  await again.click();
  // the check ends at once, and still shows for long enough to see
  await expect.poll(() => fake.checked).toEqual([box.id]);
  await expect.element(again).toHaveTextContent("Trying…");
  await expect.element(page.getByText("Checking…")).toBeVisible();
  await expect.element(page.getByText("box still cannot be reached")).toBeVisible();
  await expect.element(again).toHaveTextContent("Try again");
});

test("adding a server that needs a password opens its login, which closes once it is logged in", async () => {
  fake.hosts = [local];
  fake.checks["p@pw"] = { enabled: true, state: "login_needed", message: "p@pw: Permission denied (password)." };
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  await page.getByRole("dialog").getByLabelText("Destination").fill("p@pw");
  await page.getByRole("dialog").getByRole("button", { name: "Add host" }).click();
  const login = page.getByRole("group", { name: "Log in to pw" });
  await expect.element(login).toBeVisible();
  await expect.element(page.getByTestId("login-terminal")).toBeVisible();

  // the person answered in the terminal, and the check after it logged in
  fake.hosts = fake.hosts.map((h) => (h.kind === "ssh" ? { ...h, link: { enabled: true, state: "logged_in" } } : h));
  await expect.element(login).not.toBeInTheDocument();
  await expect.element(page.getByText("Checking…").first()).toBeVisible();
  // a login that finished is not stopped
  expect(fake.stoppedLogins).toEqual([]);
});

const probe = {
  system: "Linux",
  arch: "x86_64",
  supported: true,
  user: "root",
  home: "/root",
  host_version: null,
  pinrail_path: null,
  pinrail_version: null,
  linger: false,
  tailscale: [],
  agents: [
    { id: "claude-code", label: "Claude Code", path: "/usr/bin/claude" },
    { id: "codex", label: "Codex", path: "/usr/bin/codex" },
  ],
};

test("a server without Pinrail names the agents found on it", async () => {
  fake.hosts = [local, { ...box, link: notInstalled }];
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByText("Pinrail found Claude Code and Codex there.", { exact: false })).toBeVisible();
});

test("a linked server shows its connection, and why it reconnects", async () => {
  const linked = { probe: { ...probe, host_version: "0.7.0" }, install: "current" as const };
  fake.hosts = [
    local,
    { ...box, link: { enabled: true, state: "logged_in", ...linked, connection: { enabled: true, state: "ready" } } },
    {
      ...box,
      id: "h_lab",
      name: "lab",
      link: {
        enabled: true,
        state: "logged_in",
        ...linked,
        connection: { enabled: true, state: "reconnecting", next_in: 29.6, reason: "the host closed the connection" },
      },
    },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByTestId("host-h_box").getByText("Connected", { exact: true })).toBeVisible();
  // the server that reconnects shows its page
  await expect.element(page.getByTestId("host-h_lab").getByText("Reconnecting", { exact: true })).toBeVisible();
  await expect
    .element(page.getByText("The connection to the host dropped: the host closed the connection."))
    .toBeVisible();
});

test("a server Pinrail cannot run on says so, and so does a failed probe", async () => {
  fake.hosts = [
    local,
    {
      ...box,
      link: {
        enabled: true,
        state: "logged_in",
        probe: { ...probe, system: "FreeBSD", arch: "amd64", supported: false },
      },
    },
    {
      ...box,
      id: "h_lab",
      name: "lab",
      link: { enabled: true, state: "logged_in", probe_error: "The host's shell did not finish the probe." },
    },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await expect
    .element(
      page.getByText("FreeBSD amd64 is not supported. Pinrail runs on Linux, macOS and Windows, on x86-64 and arm64."),
    )
    .toBeVisible();
  await openHost("lab");
  await expect.element(page.getByText("The host's shell did not finish the probe.")).toBeVisible();
});

const agent = (id: string, name: string, state: HostAgent["state"], found = true): HostAgent => ({
  id,
  name,
  found,
  skill: `~/.${id}/skills/pinrail/SKILL.md`,
  state,
});

const linkedLink: Host["link"] = {
  enabled: true,
  state: "logged_in",
  probe: { ...probe, host_version: "0.7.0", pinrail_path: "/root/.local/bin/pinrail", linger: true },
  install: "current",
  connection: { enabled: true, state: "ready" },
};

const notInstalled: Host["link"] = { enabled: true, state: "logged_in", install: "needed", probe };

test("a server Pinrail logged in to says what it needs before agents can start there", async () => {
  fake.hosts = [
    local,
    { ...box, link: notInstalled },
    { ...box, id: "h_old", name: "old", link: { ...notInstalled, install: "upgrade" } },
    { ...box, id: "h_pi", name: "pi", link: { ...notInstalled, probe: { ...probe, supported: false } } },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  /** The tone of the state a server's line in the list shows, once it shows it. */
  const tone = async (id: string, label: string) => {
    const text = page.getByTestId(`host-${id}`).getByText(label, { exact: true });
    await expect.element(text).toBeVisible();
    return text.element().className;
  };
  expect(await tone("h_box", "Pinrail not installed")).toContain("is-warn");
  expect(await tone("h_old", "Upgrade needed")).toContain("is-warn");
  expect(await tone("h_pi", "Not supported")).toContain("is-danger");
});

test("Install Pinrail starts at once, and the page shows how far it got", async () => {
  fake.hosts = [local, { ...box, link: notInstalled }];
  let finish = () => {};
  fake.holdInstall = new Promise((resolve) => (finish = resolve));
  await render(<HostsSection open onLeave={onLeave} />);
  const view = page.getByTestId("host-page-h_box");
  await expect.element(view.getByText("~/.local/share/pinrail/bin")).toBeVisible();
  await view.getByRole("button", { name: "Install Pinrail on box" }).click();
  // before the server's state says so
  await expect.element(view.getByRole("heading", { name: "Installing Pinrail on box" })).toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(view.getByRole("button", { name: "Install Pinrail on box" })).not.toBeInTheDocument();
  expect(fake.installs).toEqual(["h_box"]);

  const installing = (progress: Host["link"]["progress"]) =>
    (fake.hosts = fake.hosts.map((h) =>
      h.id === "h_box" ? { ...h, link: { ...notInstalled, install: "installing", progress } } : h,
    ));
  installing({ stage: "copying", done: 2_100_000, total: 6_500_000 });
  await expect.element(view.getByText("Copying to box · 2.1 of 6.5 MB")).toBeVisible();
  // the list says only that it installs
  await expect.element(page.getByTestId("host-h_box").getByText("Installing Pinrail", { exact: true })).toBeVisible();
  installing({ stage: "checking" });
  await expect.element(view.getByText("Checking the programs on box…")).toBeVisible();
  finish();
  await expect.element(view.getByText("Connecting…")).toBeVisible();
  await expect.element(view.getByRole("heading", { name: "Installing Pinrail on box" })).not.toBeInTheDocument();
});

test("a failed upgrade says why on the page, and can be tried again", async () => {
  fake.hosts = [
    local,
    {
      ...box,
      link: { enabled: true, state: "logged_in", install: "upgrade", probe: { ...probe, host_version: "0.6.0" } },
    },
  ];
  fake.refuseInstall = "The pinrail-host copied does not run there.";
  await render(<HostsSection open onLeave={onLeave} />);
  const upgrade = page.getByRole("button", { name: "Upgrade Pinrail on box" });
  await upgrade.click();
  await expect.element(page.getByText("The pinrail-host copied does not run there.")).toBeVisible();

  fake.refuseInstall = null;
  await upgrade.click();
  await expect.element(page.getByText("The pinrail-host copied does not run there.")).not.toBeInTheDocument();
  expect(fake.installs).toEqual(["h_box", "h_box"]);
});

test("an upgrade keeps saying that it upgrades while the server's state says it installs", async () => {
  const older = {
    enabled: true,
    state: "logged_in" as const,
    install: "upgrade" as const,
    probe: { ...probe, host_version: "0.6.0" },
  };
  fake.hosts = [local, { ...box, link: older }];
  let finish = () => {};
  fake.holdInstall = new Promise((resolve) => (finish = resolve));
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Upgrade Pinrail on box" }).click();
  fake.hosts = fake.hosts.map((h) =>
    h.id === box.id ? { ...h, link: { ...older, install: "installing" as const, progress: { stage: "checking" } } } : h,
  );
  await expect.element(page.getByText("Checking the programs on box…")).toBeVisible();
  await expect.element(page.getByRole("heading", { name: "Upgrading Pinrail on box" })).toBeVisible();
  finish();
  await expect.element(page.getByRole("heading", { name: "Upgrading Pinrail on box" })).not.toBeInTheDocument();
});

test("a server with this version offers Reinstall on its page", async () => {
  const current = { ...notInstalled, install: "current" as const, probe: { ...probe, host_version: "0.7.0" } };
  fake.hosts = [local, { ...box, link: current }, { ...box, id: "h_new", name: "new", link: notInstalled }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await pick("box", "Reinstall Pinrail");
  await expect.poll(() => fake.installs).toEqual(["h_box"]);

  // one without Pinrail has the button alone
  await openHost("new");
  await expect.element(page.getByRole("button", { name: "Install Pinrail on new" })).toBeVisible();
  await page.getByRole("button", { name: "More actions for new" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Reinstall Pinrail" })).not.toBeInTheDocument();
});

test("Uninstall names what stops, says why it failed, and leaves the server to install on again", async () => {
  const linked: Host = {
    ...box,
    link: {
      ...notInstalled,
      install: "current",
      probe: { ...probe, host_version: "0.7.0", linger: true },
      connection: { enabled: true, state: "ready" },
    },
  };
  fake.hosts = [local, linked];
  const run = {
    agent: "claude-code",
    folder: "/srv/site",
    started_at: "2026-12-20T10:00:00Z",
    session: { agent: "claude-code", id: "s1" },
  };
  fake.runs = [
    { ...run, id: "run_1", host: "h_box" },
    { ...run, id: "run_2", host: "local", session: { agent: "claude-code", id: "s2" } },
  ] as unknown as Run[];
  fake.shells = [
    { terminal: "h_box:t_1", host: "h_box", folder: "/srv/site", repo: null, program: null, busy: false },
    { terminal: "local:t_1", host: "local", folder: "/code/here", repo: null, program: null, busy: false },
  ] as unknown as Shell[];
  core.answer("sessions", {
    sessions: [
      { agent: "claude-code", id: "s1", title: "Fix the login", waiting: { questions: 0, reviews: 0 } },
      { agent: "claude-code", id: "s2", title: "On this computer", waiting: { questions: 0, reviews: 0 } },
    ],
  });
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  const dialog = page.getByRole("dialog");
  await pick("box", "Remove from Pinrail…");
  await expect.element(dialog.getByText("Pinrail stays installed on the host.", { exact: false })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();

  fake.refuseUninstall = "The Pinrail app keeps its data on this host.";
  await pick("box", "Uninstall Pinrail…");
  await expect.element(dialog.getByRole("heading", { name: "Uninstall Pinrail from box?" })).toBeVisible();
  await expect.element(dialog.getByRole("listitem").first()).toHaveTextContent("Fix the loginAgent");
  await expect.element(dialog.getByRole("listitem").last()).toHaveTextContent("siteTerminal");
  expect(dialog.getByRole("listitem").elements()).toHaveLength(2);
  await expect.element(dialog.getByText("loginctl disable-linger")).toBeVisible();
  await expect.element(dialog.getByText("~/.local/share/pinrail/host/chats")).toBeVisible();
  const confirm = dialog.getByRole("button", { name: "Uninstall", exact: true });
  await confirm.click();
  await expect.element(dialog.getByText("The Pinrail app keeps its data on this host.")).toBeVisible();

  fake.refuseUninstall = null;
  await confirm.click();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(fake.uninstalls).toEqual(["h_box", "h_box"]);
  await expect.element(page.getByRole("button", { name: "Install Pinrail on box" })).toBeVisible();
  // there is nothing left to uninstall
  await page.getByRole("button", { name: "More actions for box" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Remove from Pinrail…" })).toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Uninstall Pinrail…" })).not.toBeInTheDocument();
});

test("a reinstall that fails says so on the page of a server that still works", async () => {
  fake.hosts = [local, { ...box, link: linkedLink }];
  fake.agents.h_box = [agent("claude-code", "Claude Code", "connected")];
  fake.refuseInstall = "The download failed.";
  await render(<HostsSection open onLeave={onLeave} />);
  await pick("box", "Reinstall Pinrail");
  await expect.element(page.getByText("Pinrail could not be reinstalled: The download failed.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "New session" })).toBeVisible();
  fake.refuseInstall = null;
  await page.getByRole("button", { name: "Reinstall Pinrail on box" }).click();
  await expect.element(page.getByText("The download failed.", { exact: false })).not.toBeInTheDocument();
});

test("adding a server a key logs in to opens its page with Install Pinrail", async () => {
  fake.hosts = [local];
  fake.checks["p@box"] = notInstalled;
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  await page.getByRole("dialog").getByLabelText("Destination").fill("p@box");
  await page.getByRole("dialog").getByRole("button", { name: "Add host" }).click();
  await expect.element(page.getByRole("button", { name: "Install Pinrail on box" })).toBeVisible();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
});

test("a server whose login shell does not find pinrail shows it on its page alone", async () => {
  fake.hosts = [
    local,
    { ...box, link: { ...notInstalled, install: "current", probe: { ...probe, host_version: "0.7.0" } } },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByTestId("host-page-h_box").getByText("Connecting…")).toBeVisible();
  // it matters only to agents started outside Pinrail, so the list does not show it
  await expect.element(page.getByTestId("host-h_box").getByText("PATH", { exact: false })).not.toBeInTheDocument();
});

const windowsProbe = { ...probe, system: "Windows", arch: "arm64", user: "dev", home: "C:\\Users\\dev", linger: null };

test("a Windows server that finds its pinrail shows no warning about the PATH", async () => {
  const found = { ...windowsProbe, host_version: "0.8.1", pinrail_path: "C:\\Users\\Dev\\.local\\bin\\pinrail.exe" };
  fake.agents.h_box = [agent("claude-code", "Claude Code", "connected")];
  fake.hosts = [local, { ...box, link: { ...linkedLink, probe: found } }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await expect.element(page.getByRole("list", { name: "Agents on box" })).toBeVisible();
  await expect.element(page.getByText("so that agents you start yourself", { exact: false })).not.toBeInTheDocument();
});

test("a Windows server that does not find pinrail names the folder to add to its PATH", async () => {
  const missing = { ...windowsProbe, host_version: "0.8.1" };
  fake.agents.h_box = [agent("claude-code", "Claude Code", "connected")];
  fake.hosts = [local, { ...box, link: { ...linkedLink, probe: missing } }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await expect.element(page.getByText("%USERPROFILE%\\.local\\bin")).toBeVisible();
  await expect.element(page.getByText("export PATH", { exact: false })).not.toBeInTheDocument();
});

test("a Windows server without Pinrail names the Windows folders it installs into", async () => {
  fake.hosts = [local, { ...box, link: { ...notInstalled, probe: windowsProbe } }];
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByText("%LOCALAPPDATA%\\dev.pinrail.desktop\\bin")).toBeVisible();
  await expect.element(page.getByText("~/.local/share/pinrail/bin")).not.toBeInTheDocument();
});

/** An agent that runs on `host`, and its session, which needs the person,
 *  works or is idle. */
const running = (host: string, id: string, title: string, attention: "needs_you" | "working" | "idle") => ({
  run: {
    id: `run_${id}`,
    host,
    agent: "claude-code",
    state: "running",
    folder: "/srv/api",
    started_at: new Date(Date.now() - 8 * 60_000).toISOString(),
    session: { agent: "claude-code", id },
  } as unknown as Run,
  session: {
    agent: "claude-code",
    id,
    title,
    attention,
    presence: { state: "working" },
    running: true,
    waiting: { questions: 0, reviews: 0 },
  },
});

test("the list says what runs on each host, and the page opens a session", async () => {
  const all = [
    running("h_box", "s1", "Add rate limiting", "needs_you"),
    running("h_box", "s2", "Fix the checkout test", "working"),
    running("local", "s3", "On this computer", "idle"),
  ];
  fake.runs = all.map((r) => r.run);
  core.answer("sessions", { sessions: all.map((r) => r.session) });
  fake.hosts = [local, { ...box, link: linkedLink }, { ...box, id: "h_lab", name: "lab", link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  const line = (id: string) => page.getByTestId(`host-${id}`).getByTestId("host-item-line");
  await expect.element(line("h_box").getByText("1 needs you", { exact: true })).toHaveClass("is-warn");
  await expect.element(line("h_box").getByText("1 working", { exact: true })).toBeVisible();
  await expect.element(line("local").getByText("1 idle", { exact: true })).toBeVisible();
  await expect.element(line("h_lab").getByText("Nothing running", { exact: true })).toBeVisible();

  const list = page.getByRole("list", { name: "Running on box" });
  await expect.element(list.getByText("Needs you")).toBeVisible();
  expect(list.getByRole("listitem").elements()).toHaveLength(2);
  await list.getByRole("button", { name: /Fix the checkout test.*Working/ }).click();
  expect(onLeave).toHaveBeenCalledOnce();
});

test("a host with many sessions shows the first few, those that need the person first", async () => {
  const all = [
    ...[1, 2, 3, 4, 5, 6].map((n) => running("h_box", `i${n}`, `Idle ${n}`, "idle")),
    running("h_box", "w", "At work", "working"),
    running("h_box", "n", "Waiting", "needs_you"),
  ];
  fake.runs = all.map((r) => r.run);
  core.answer("sessions", { sessions: all.map((r) => r.session) });
  fake.hosts = [local, { ...box, link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  const rows = page.getByRole("list", { name: "Running on box" }).getByRole("listitem");
  await expect.element(rows.nth(0).getByText("Waiting")).toBeVisible();
  await expect.element(rows.nth(1).getByText("At work")).toBeVisible();
  expect(rows.elements()).toHaveLength(5);
  // the list leaves out the idle ones
  await expect.element(page.getByTestId("host-h_box").getByText("1 working", { exact: true })).toBeVisible();
  await expect.element(page.getByTestId("host-h_box").getByText("6 idle", { exact: true })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Show 3 more" }).click();
  await expect.element(page.getByText("Idle 6")).toBeVisible();
  await page.getByRole("button", { name: "Show fewer" }).click();
  await expect.element(page.getByText("Idle 6")).not.toBeInTheDocument();
});

/** Three sessions: two on the server box and one on this computer. */
async function threeRunning() {
  const all = [
    running("h_box", "s1", "Add rate limiting", "needs_you"),
    running("h_box", "s2", "Fix the checkout test", "working"),
    running("local", "s3", "On this computer", "idle"),
  ];
  fake.runs = all.map((r) => r.run);
  core.answer("sessions", { sessions: all.map((r) => r.session) });
  fake.hosts = [local, { ...box, link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
}

test("Stop stops that session alone, and offers Force stop when it has not exited", async () => {
  await threeRunning();
  const list = page.getByRole("list", { name: "Running on box" });
  const stop = list.getByRole("button", { name: "Stop Fix the checkout test", exact: true });
  await stop.click();
  expect(fake.stopped).toEqual([["run_s2", false]]);
  await expect.element(stop).toHaveTextContent("Stopping…");
  await expect.element(stop).toBeDisabled();
  expect(onLeave).not.toHaveBeenCalled();

  const later = Date.now() + 11_000;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => later);
  try {
    await list.getByRole("button", { name: "Force stop Fix the checkout test" }).click();
  } finally {
    clock.mockRestore();
  }
  expect(fake.stopped[1]).toEqual(["run_s2", true]);
});

test("a session that could not be stopped can be stopped again", async () => {
  fake.failStop = true;
  await threeRunning();
  const stop = page.getByRole("button", { name: "Stop Add rate limiting", exact: true });
  await stop.click();
  await expect.element(page.getByText("The host did not answer.")).toBeVisible();
  await expect.element(stop).toBeEnabled();
});

test("Stop all asks first, then stops every session on that host", async () => {
  await threeRunning();
  await page.getByRole("button", { name: "Stop all…" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: "Stop all 2 sessions on box?" })).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(fake.stopped).toEqual([]);
  await page.getByRole("button", { name: "Stop all…" }).click();
  await dialog.getByRole("button", { name: "Stop all sessions" }).click();
  await expect.poll(() => fake.stopped.map(([id]) => id)).toEqual(["run_s1", "run_s2"]);
});

test("what runs on a server still shows while it cannot be reached", async () => {
  const one = running("h_box", "s1", "Add rate limiting", "working");
  fake.runs = [one.run];
  core.answer("sessions", { sessions: [one.session] });
  fake.hosts = [
    local,
    { ...box, link: refused as Host["link"] },
    { ...box, id: "h_lab", name: "lab", link: refused as Host["link"] },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByRole("list", { name: "Running on box" }).getByText("Add rate limiting")).toBeVisible();
  // nothing there can be stopped until it is connected
  await expect.element(page.getByRole("button", { name: "Stop Add rate limiting" })).not.toBeInTheDocument();
  // with nothing there, the page has the problem alone
  await openHost("lab");
  await expect.element(page.getByText("lab cannot be reached")).toBeVisible();
  await expect.element(page.getByText("Running now")).not.toBeInTheDocument();
});

const shell = (host: string, id: string, folder: string, command?: string[]): Shell => ({
  terminal: `${host}:${id}`,
  host,
  folder,
  repo: null,
  started_at: new Date(Date.now() - 2 * 3_600_000).toISOString(),
  program: command ? { pid: 2, name: command[0], args: command } : { pid: 1, name: "zsh", args: ["-zsh"] },
  busy: !!command,
});

/** Three terminals: two on the server box, one of them with a program,
 *  and one on this computer. */
async function threeTerminals() {
  fake.shells = [
    shell("h_box", "a", "/home/me/api"),
    shell("h_box", "b", "/home/me/web", ["npm", "run", "dev"]),
    shell("local", "c", "/Users/me/notes"),
  ];
  fake.hosts = [local, { ...box, link: linkedLink }, { ...box, id: "h_lab", name: "lab", link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
}
const terminals = page.getByRole("list", { name: "Terminals on box" });
const closeTerminal = (name: string) => page.getByRole("button", { name: `Close the terminal ${name}`, exact: true });

test("the page of a host lists its terminals, and a click shows one in the panel", async () => {
  await threeTerminals();
  await expect.element(terminals.getByText("npm run dev")).toBeVisible();
  await expect.element(terminals.getByText("~/api, for 2h")).toBeVisible();
  expect(terminals.getByRole("listitem").elements()).toHaveLength(2);
  const asked: string[] = [];
  const listen = (event: Event) => asked.push((event as CustomEvent<Shell>).detail.terminal);
  window.addEventListener("pinrail:show-terminal", listen);
  try {
    await terminals.getByRole("button", { name: /^npm run dev/ }).click();
    await expect.poll(() => asked).toEqual(["h_box:b"]);
    expect(onLeave).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener("pinrail:show-terminal", listen);
  }
  await openHost("lab");
  await expect.element(page.getByText("Nothing is running on lab.")).toBeVisible();
  await expect.element(page.getByText("Terminals", { exact: true })).not.toBeInTheDocument();
});

test("Close ends a terminal, and asks first while a program runs in it", async () => {
  await threeTerminals();
  await closeTerminal("api").click();
  await expect.element(closeTerminal("api")).not.toBeInTheDocument();
  expect(fake.closed).toEqual(["h_box:a"]);

  await closeTerminal("npm run dev").click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("npm run dev")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(fake.closed).toHaveLength(1);
  await closeTerminal("npm run dev").click();
  await dialog.getByRole("button", { name: "Close terminal" }).click();
  await expect.element(terminals).not.toBeInTheDocument();
  expect(fake.closed).toEqual(["h_box:a", "h_box:b"]);
});

test("Close all asks first, then closes the terminals of that host alone", async () => {
  await threeTerminals();
  await page.getByRole("button", { name: "Close all…" }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading", { name: "Close all 2 terminals on box?" })).toBeVisible();
  expect(fake.closed).toEqual([]);
  await dialog.getByRole("button", { name: "Close all terminals" }).click();
  await expect.poll(() => fake.closed).toEqual(["h_box:a", "h_box:b"]);
});

test("a terminal that could not be closed can be closed again", async () => {
  fake.failClose = true;
  await threeTerminals();
  await closeTerminal("api").click();
  await expect.element(page.getByText("The host did not answer.")).toBeVisible();
  await expect.element(closeTerminal("api")).toBeEnabled();
});

test("Open a terminal leaves Settings and opens one on the server", async () => {
  fake.hosts = [local, { ...box, link: linkedLink }];
  const asked: unknown[] = [];
  const listen = (event: Event) => asked.push((event as CustomEvent).detail);
  window.addEventListener("pinrail:open-terminal", listen);
  try {
    await render(<HostsSection open onLeave={onLeave} />);
    await pick("box", "Open a terminal");
    expect(asked).toEqual([{ host: "h_box" }]);
    expect(onLeave).toHaveBeenCalledOnce();
  } finally {
    window.removeEventListener("pinrail:open-terminal", listen);
  }
});

test("each agent on a server has its state and its buttons", async () => {
  fake.agents.h_box = [agent("claude-code", "Claude Code", "absent"), agent("codex", "Codex", "outdated")];
  fake.hosts = [local, { ...box, link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  const list = page.getByRole("list", { name: "Agents on box" });
  await expect.element(list).toBeVisible();
  await expect.element(page.getByTestId("host-agent-codex").getByText("Update available")).toBeVisible();

  await list.getByRole("button", { name: "Connect Claude Code" }).click();
  await expect
    .element(page.getByTestId("host-agent-claude-code").getByText("Connected", { exact: true }))
    .toBeVisible();
  await list.getByRole("button", { name: "Update Codex" }).click();
  await expect.element(page.getByTestId("host-agent-codex").getByText("Connected", { exact: true })).toBeVisible();
  await list.getByRole("button", { name: "More actions for Claude Code" }).click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect.element(page.getByTestId("host-agent-claude-code").getByText("Not connected")).toBeVisible();
});

test("a server that is not connected has no agents to set up", async () => {
  fake.hosts = [local, { ...box, link: { enabled: true, state: "logged_in", probe } }];
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByTestId("host-page-h_box")).toBeVisible();
  await expect.element(page.getByRole("list", { name: "Agents on box" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: /^(Connect|Update) / })).not.toBeInTheDocument();
});

test("a server that keeps lingering off shows the command that keeps its agents running", async () => {
  fake.hosts = [
    local,
    { ...box, link: { ...linkedLink, probe: { ...linkedLink.probe!, linger: false } } },
    { ...box, id: "h_lab", name: "lab", link: linkedLink },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByText(`sudo loginctl enable-linger ${probe.user}`)).toBeVisible();
  await expect.element(page.getByText("Agents on box stop when you log out of it.", { exact: false })).toBeVisible();
  await expect.element(page.getByText("Agents on lab stop", { exact: false })).not.toBeInTheDocument();
});

const device = (key: string, name: string, self = false): HostDevice => ({
  key,
  name,
  paired_at: "2026-12-20T10:00:00Z",
  this: self,
  removing: false,
});

test("a server paired with this computer alone has nothing to manage", async () => {
  fake.devices.h_box = [device("a1", "MacBook", true)];
  fake.hosts = [local, { ...box, link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await expect.element(page.getByText("Paired devices")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Manage the paired devices" })).not.toBeInTheDocument();
});

test("another device paired with a server is removed after asking", async () => {
  fake.devices.h_box = [device("a1", "MacBook", true), device("b2", "Studio")];
  fake.hosts = [local, { ...box, link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await manageDevices();
  const list = page.getByRole("list", { name: "Devices paired with box" });
  await expect.element(list.getByText("This computer.", { exact: false })).toBeVisible();
  await expect.element(list.getByRole("button", { name: "Unpair MacBook" })).not.toBeInTheDocument();

  await list.getByRole("button", { name: "Unpair Studio" }).click();
  const dialog = page.getByRole("dialog", { name: "Unpair Studio from box?" });
  await expect.element(dialog).toBeVisible();
  expect(fake.devices.h_box).toHaveLength(2);
  await dialog.getByRole("button", { name: "Unpair" }).click();
  await expect.element(list.getByText("Studio")).not.toBeInTheDocument();
  expect(fake.devices.h_box.map((d) => d.name)).toEqual(["MacBook"]);
});

test("a device removed while its server is not connected says when it goes", async () => {
  fake.devices.h_box = [device("a1", "MacBook", true), device("b2", "Studio")];
  fake.devicesWait = true;
  fake.hosts = [local, { ...box, link: { enabled: true, state: "unreachable" } }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await manageDevices();
  await page.getByRole("button", { name: "Unpair Studio" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Unpair" }).click();
  await expect.element(page.getByText("Unpaired once Pinrail connects to box.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Unpair Studio" })).not.toBeInTheDocument();
});

const found: HostDirect = {
  addresses: [
    { address: "100.90.142.95", network: "tailscale" },
    { address: "192.168.1.20", network: "lan" },
    { address: "204.168.232.241", network: "other" },
  ],
  direct: null,
};

test("a server's page says how it is reached", async () => {
  const direct = {
    enabled: true,
    state: "ready",
    route: "direct",
    address: "100.90.142.95",
    network: "tailscale",
  } as const;
  fake.direct.h_lab = { ...found, direct: { addresses: ["100.90.142.95"], port: 47620 } };
  fake.hosts = [
    local,
    { ...box, link: { ...linkedLink, connection: { enabled: true, state: "ready", route: "ssh" } } },
    { ...box, id: "h_lab", name: "lab", link: { ...linkedLink, connection: direct } },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByText("Connected over SSH")).toBeVisible();
  await openHost("lab");
  await expect.element(page.getByText("Connected directly over Tailscale")).toBeVisible();
  await expect.element(page.getByText("100.90.142.95", { exact: true })).toBeVisible();
});

test("a server with a direct address that does not answer says it is reached over SSH", async () => {
  fake.direct.h_box = { ...found, direct: { addresses: ["100.90.142.95"], port: 47620 } };
  fake.hosts = [
    local,
    { ...box, link: { ...linkedLink, connection: { enabled: true, state: "ready", route: "ssh" } } },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await expect.element(page.getByText("because Tailscale does not answer")).toBeVisible();
  await openRoute();
  await expect.element(page.getByText("No answer now")).toBeVisible();
  await expect.element(page.getByText("Check that Tailscale is running", { exact: false })).toBeVisible();
});

test("a server's route is chosen on its page, and takes effect with Save", async () => {
  fake.direct.h_box = found;
  fake.hosts = [local, { ...box, link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await openRoute();
  const route = page.getByRole("radiogroup", { name: "Route" });
  // SSH until a direct address is chosen, Tailscale first
  await expect.element(route.getByRole("radio", { name: "SSH only" })).toBeChecked();
  expect(route.getByRole("radio").elements()[1].closest("label")?.textContent).toContain("100.90.142.95");
  await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();

  // a public address warns, and another is typed
  await route.getByRole("radio", { name: /204\.168\.232\.241/ }).click();
  await expect.element(page.getByText("may be reachable from the internet", { exact: false })).toBeVisible();
  await route.getByRole("radio", { name: /^Another address/ }).click();
  await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await page.getByRole("textbox", { name: "IP address" }).fill("10.8.0.2");
  await page.getByRole("button", { name: "Change port" }).click();
  await page.getByRole("textbox", { name: "Port" }).fill("47700");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.element(page.getByRole("button", { name: "Save" })).not.toBeInTheDocument();
  expect(fake.direct.h_box.direct).toEqual({ addresses: ["10.8.0.2"], port: 47700 });
  await openRoute();
  await expect.element(page.getByRole("textbox", { name: "IP address" })).toHaveValue("10.8.0.2");
  await expect.element(page.getByRole("textbox", { name: "Port" })).toHaveValue("47700");

  // SSH only turns the direct connection off
  await route.getByRole("radio", { name: "SSH only" }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.element(page.getByRole("button", { name: "Save" })).not.toBeInTheDocument();
  expect(fake.direct.h_box.direct).toBeNull();
});

test("Cancel puts the route back as it is set", async () => {
  fake.direct.h_box = found;
  fake.hosts = [local, { ...box, link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await openRoute();
  const route = page.getByRole("radiogroup", { name: "Route" });
  await route.getByRole("radio", { name: /100\.90\.142\.95/ }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect.element(route).not.toBeInTheDocument();
  await openRoute();
  await expect.element(route.getByRole("radio", { name: "SSH only" })).toBeChecked();
  expect(fake.direct.h_box.direct).toBeNull();
});

test("a server whose route was just changed says that it switches", async () => {
  fake.direct.h_box = found;
  fake.hosts = [
    local,
    { ...box, link: { ...linkedLink, connection: { enabled: true, state: "ready", route: "ssh" } } },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await openRoute();
  await page.getByRole("radio", { name: /100\.90\.142\.95/ }).click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect.element(page.getByText("Switching to Tailscale…")).toBeVisible();
  await expect.element(page.getByText("because Tailscale does not answer")).not.toBeInTheDocument();
});

test("a server that is not connected has no route to choose", async () => {
  fake.hosts = [local, { ...box, link: { enabled: true, state: "unreachable" } }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await expect.element(page.getByText("box cannot be reached")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Change the route" })).not.toBeInTheDocument();
});

const LINK = "pinrail://pair?address=100.90.142.95&port=47620&host=aG9zdA&secret=c2VjcmV0";

/** A server paired with a code, connected directly over Tailscale. */
const pi: Host = {
  ...local,
  id: "h_pi",
  name: "pi",
  kind: "direct",
  target: null,
  link: {
    enabled: true,
    state: "paired",
    connection: { enabled: true, state: "ready", route: "direct", address: "100.90.142.95", network: "tailscale" },
  },
};

test("Pair with a code shows the code, and adds the server once the server confirms it", async () => {
  fake.hosts = [local];
  let release = () => {};
  fake.holdPairing = new Promise((resolve) => (release = resolve));
  fake.pairingEnds = { state: "paired", host: pi };
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Pair with a code" }).click();
  await expect.element(dialog.getByText("pinrail-host pair-code", { exact: true })).toBeVisible();
  await expect.element(dialog.getByRole("button", { name: "Pair" })).toBeDisabled();
  await dialog.getByLabelText("Pairing link").fill(LINK);
  await expect.element(dialog.getByLabelText("Name")).toHaveValue("");
  await dialog.getByLabelText("Name").fill("pi");
  await dialog.getByRole("button", { name: "Pair" }).click();
  await expect.element(dialog.getByLabelText("Pairing code")).toHaveTextContent("123 456");
  // the way to add it cannot change while it waits
  await expect.element(dialog.getByRole("radio", { name: "With SSH" })).toBeDisabled();
  expect(fake.pairings).toEqual([[LINK, "pi"]]);

  release();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("host-page-h_pi").getByText("Paired with a code")).toBeVisible();
  await expect
    .element(page.getByTestId("host-page-h_pi").getByText("Connected directly over Tailscale").first())
    .toBeVisible();
  expect(fake.cancelledPairings).toEqual([]);
});

test("a code the server does not confirm, or a link it refuses, says so in the dialog", async () => {
  fake.hosts = [local];
  fake.pairingEnds = { state: "refused" };
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Pair with a code" }).click();
  await dialog.getByLabelText("Pairing link").fill(LINK);
  await dialog.getByRole("button", { name: "Pair" }).click();
  await expect.element(dialog.getByText("The host did not confirm the code.", { exact: false })).toBeVisible();
  // the used link is cleared for a new one
  await expect.element(dialog.getByLabelText("Pairing link")).toHaveValue("");

  fake.refusePairing = "This is not a pairing link.";
  await dialog.getByLabelText("Pairing link").fill("pinrail://nope");
  await dialog.getByRole("button", { name: "Pair" }).click();
  await expect.element(dialog.getByText("This is not a pairing link.", { exact: false })).toBeVisible();
});

test("closing the dialog while it waits for the server stops the pairing", async () => {
  fake.hosts = [local];
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Pair with a code" }).click();
  await dialog.getByLabelText("Pairing link").fill(LINK);
  await dialog.getByRole("button", { name: "Pair" }).click();
  await expect.element(dialog.getByLabelText("Pairing code")).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  expect(fake.cancelledPairings).toEqual(["hp_1"]);
});

test("closing the dialog before the pairing has started stops it once it starts", async () => {
  fake.hosts = [local];
  let release = () => {};
  fake.holdStart = new Promise((resolve) => (release = resolve));
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Pair with a code" }).click();
  await dialog.getByLabelText("Pairing link").fill(LINK);
  await dialog.getByRole("button", { name: "Pair" }).click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  release();
  await expect.poll(() => fake.cancelledPairings).toEqual(["hp_1"]);
});

test("a pairing that cannot be followed is stopped", async () => {
  fake.hosts = [local];
  fake.failPolling = "The app stopped answering.";
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Pair with a code" }).click();
  await dialog.getByLabelText("Pairing link").fill(LINK);
  await dialog.getByRole("button", { name: "Pair" }).click();
  await expect.element(dialog.getByText("The app stopped answering.", { exact: false })).toBeVisible();
  expect(fake.cancelledPairings).toEqual(["hp_1"]);
});

test("leaving Settings while a pairing waits stops it", async () => {
  fake.hosts = [local];
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Pair with a code" }).click();
  await dialog.getByLabelText("Pairing link").fill(LINK);
  await dialog.getByRole("button", { name: "Pair" }).click();
  await expect.element(dialog.getByLabelText("Pairing code")).toBeVisible();
  await cleanup();
  expect(fake.cancelledPairings).toEqual(["hp_1"]);
});

const WINDOWS_INSTALL = "& ([scriptblock]::Create((irm https://pinrail.dev/install.ps1))) -Server";
const WINDOWS_PAIR_CODE = '& "$env:LOCALAPPDATA\\dev.pinrail.desktop\\bin\\pinrail-host.exe" pair-code';

test("Pair with a code shows the PowerShell commands for a Windows server", async () => {
  fake.hosts = [local];
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "Pair with a code" }).click();
  await expect.element(dialog.getByText("install.sh", { exact: false })).toBeVisible();
  await dialog.getByRole("radio", { name: "Windows" }).click();
  await expect.element(dialog.getByText(WINDOWS_INSTALL, { exact: true })).toBeVisible();
  await expect.element(dialog.getByText(WINDOWS_PAIR_CODE, { exact: true })).toBeVisible();
  await expect.element(dialog.getByText("install.sh", { exact: false })).not.toBeInTheDocument();
  await expect.element(dialog.getByText("pinrail-host pair-code", { exact: true })).not.toBeInTheDocument();
});

test("a Windows server that unpaired this computer shows the PowerShell command, and Pair again shows Windows", async () => {
  const link = { ...pi.link, connection: { enabled: true, state: "unpaired" as const } };
  fake.hosts = [local, { ...pi, system: "windows", unpaired: true, link }];
  await render(<HostsSection open onLeave={onLeave} />);
  const row = page.getByTestId("host-page-h_pi");
  await expect.element(row.getByText(WINDOWS_PAIR_CODE, { exact: true })).toBeVisible();
  await row.getByRole("button", { name: "Pair again with pi" }).click();
  await expect.element(page.getByRole("dialog").getByRole("radio", { name: "Windows" })).toBeChecked();
});

test("a server paired with a code shows the command that upgrades it, and has no SSH route", async () => {
  const command = "curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server";
  fake.direct.h_pi = { ...found, direct: { addresses: ["100.90.142.95"], port: 47620 } };
  fake.hosts = [local, { ...pi, link: { ...pi.link, install: "upgrade", upgrade_command: command } }];
  await render(<HostsSection open onLeave={onLeave} />);
  const row = page.getByTestId("host-page-h_pi");
  await expect.element(row.getByText("Run this on pi to upgrade it", { exact: false })).toBeVisible();
  await expect.element(row.getByText(command, { exact: true })).toBeVisible();
  await expect.element(row.getByRole("button", { name: `Copy ${command}` })).toBeVisible();

  await openHost("pi");
  // uninstalling needs SSH
  await page.getByRole("button", { name: "More actions for pi" }).click();
  await expect.element(page.getByRole("menuitem", { name: "Uninstall Pinrail…" })).not.toBeInTheDocument();
  // with no SSH, it always has an address
  await openRoute();
  const route = page.getByRole("radiogroup", { name: "Route" });
  await expect.element(route.getByRole("radio", { name: /100\.90\.142\.95/ })).toBeChecked();
  await expect.element(route.getByRole("radio", { name: "SSH only" })).not.toBeInTheDocument();
});

const usedBy = (change: object) => ({
  enabled: true,
  state: "taken_over" as const,
  by: { name: "MacBook", since: new Date().toISOString(), agents: 2 },
  lost: false,
  ...change,
});

test("a server in use names the computer that uses it, and Take over asks first", async () => {
  fake.hosts = [local, { ...pi, link: { ...pi.link, connection: usedBy({}) } }];
  await render(<HostsSection open onLeave={onLeave} />);
  const detail = page.getByTestId("host-page-h_pi");
  await expect.element(detail.getByText("In use by MacBook", { exact: true })).toBeVisible();
  await expect.element(page.getByTestId("host-h_pi").getByText("In use by MacBook")).toBeVisible();
  await expect.element(detail.getByText(/^MacBook has been using pi since \d\d[:.]\d\d/)).toBeVisible();

  await detail.getByRole("button", { name: "Take over pi" }).click();
  const dialog = page.getByRole("dialog", { name: "Take over pi?" });
  await expect.element(dialog.getByText(/2 agents run on pi and keep running\.$/)).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(fake.takenOver).toEqual([]);
  await detail.getByRole("button", { name: "Take over pi" }).click();
  await dialog.getByRole("button", { name: "Take over" }).click();
  await expect.element(detail.getByText("Connected directly over Tailscale")).toBeVisible();
  expect(fake.takenOver).toEqual(["h_pi"]);
});

test("a server that another computer took says which one, and offers Take back", async () => {
  fake.hosts = [local, { ...pi, link: { ...pi.link, connection: usedBy({ lost: true }) } }];
  await render(<HostsSection open onLeave={onLeave} />);
  const detail = page.getByTestId("host-page-h_pi");
  await expect.element(detail.getByText(/^MacBook took over pi at \d\d[:.]\d\d/)).toBeVisible();
  await detail.getByRole("button", { name: "Take back pi" }).click();
  await page.getByRole("dialog", { name: "Take back pi?" }).getByRole("button", { name: "Take back" }).click();
  await expect.poll(() => fake.takenOver).toEqual(["h_pi"]);
});

test("a server of an earlier version, which names no computer, still says it is in use", async () => {
  fake.hosts = [local, { ...pi, link: { ...pi.link, connection: { enabled: true, state: "taken_over" } } }];
  await render(<HostsSection open onLeave={onLeave} />);
  const detail = page.getByTestId("host-page-h_pi");
  await expect.element(detail.getByText("In use", { exact: true })).toBeVisible();
  await expect.element(detail.getByText(/^Another computer is using pi\./)).toBeVisible();
  await detail.getByRole("button", { name: "Take over pi" }).click();
  await expect.element(page.getByRole("dialog").getByText(/The agents on pi keep running\.$/)).toBeVisible();
});

test("this computer, used as a server by another one, says so and offers Take over", async () => {
  fake.hosts = [{ ...local, link: usedBy({}) }];
  await render(<HostsSection open onLeave={onLeave} />);
  const text = page.getByText(/^MacBook has been using this computer since/);
  await expect.element(text).toBeVisible();
  await page.getByRole("button", { name: "Take over This computer" }).click();
  await page
    .getByRole("dialog", { name: "Take over this computer?" })
    .getByRole("button", { name: "Take over" })
    .click();
  await expect.element(text).not.toBeInTheDocument();
  expect(fake.takenOver).toEqual(["local"]);
});

test("the route of a server paired with a code keeps the addresses the page does not show", async () => {
  fake.direct.h_pi = { ...found, direct: { addresses: ["100.90.142.95", "10.8.0.2"], port: 47620 } };
  fake.hosts = [local, pi];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("pi");
  await openRoute();
  await expect.element(page.getByText("checks that this computer can reach it", { exact: false })).toBeVisible();
  await expect.element(page.getByText("uses SSH", { exact: false })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Change port" }).click();
  await page.getByLabelText("Port").fill("47700");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.element(page.getByRole("button", { name: "Save" })).not.toBeInTheDocument();
  expect(fake.direct.h_pi.direct).toEqual({ addresses: ["100.90.142.95", "10.8.0.2"], port: 47700 });
});

test("a server removed while it cannot be reached shows the command that unpairs this computer there", async () => {
  const command = "~/.local/share/pinrail/bin/pinrail-host unpair --device abc";
  fake.unpairCommand = command;
  fake.hosts = [local, pi];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("pi");
  await pick("pi", "Remove from Pinrail…");
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  const dialog = page.getByRole("dialog", { name: "pi is removed" });
  await expect.element(dialog.getByText(command, { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();
  await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  await expect.element(page.getByTestId("host-h_pi")).not.toBeInTheDocument();
});

test("an address typed by hand is told apart by its network", () => {
  expect(typedNetwork("100.90.142.95")).toBe("tailscale");
  expect(typedNetwork("192.168.1.20")).toBe("lan");
  expect(typedNetwork("10.8.0.2")).toBe("lan");
  expect(typedNetwork("203.0.113.7")).toBe("other");
  expect(typedNetwork("fd7a:115c:a1e0::1")).toBe("tailscale");
  expect(typedNetwork("2001:db8::1")).toBe("other");
  expect(typedNetwork("not an address")).toBeUndefined();
});

test("a public address typed as the route is warned about", async () => {
  fake.direct.h_box = found;
  fake.hosts = [local, { ...box, link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await openRoute();
  await page.getByRole("radio", { name: /^Another address/ }).click();
  await page.getByLabelText("IP address").fill("203.0.113.7");
  await expect.element(page.getByText("may be reachable from the internet", { exact: false })).toBeVisible();
  await page.getByLabelText("IP address").fill("10.8.0.2");
  await expect.element(page.getByText("may be reachable from the internet", { exact: false })).not.toBeInTheDocument();
});

test("a server reached with SSH that another computer unpaired this one from offers Pair again", async () => {
  fake.hosts = [local, { ...box, link: linkedLink, unpaired: true }];
  await render(<HostsSection open onLeave={onLeave} />);
  const row = page.getByTestId("host-page-h_box");
  await expect.element(row.getByText("Pinrail connects to it over SSH only.", { exact: false })).toBeVisible();
  await row.getByRole("button", { name: "Pair again with box" }).click();
  await expect
    .element(row.getByText("Pinrail connects to it over SSH only.", { exact: false }))
    .not.toBeInTheDocument();
});

test("a server paired with a code that unpaired this computer opens Pair with a code from Pair again", async () => {
  const unpaired = {
    ...pi,
    unpaired: true,
    link: { ...pi.link, connection: { enabled: true, state: "unpaired" as const } },
  };
  fake.hosts = [local, unpaired];
  await render(<HostsSection open onLeave={onLeave} />);
  const row = page.getByTestId("host-page-h_pi");
  await expect.element(row.getByText("No longer paired")).toBeVisible();
  await expect.element(row.getByText("pinrail-host pair-code")).toBeVisible();
  await row.getByRole("button", { name: "Pair again with pi" }).click();
  await expect
    .element(page.getByRole("dialog", { name: "Add a remote host" }).getByRole("radio", { name: "Pair with a code" }))
    .toBeChecked();
});

test("a server paired with a code that keeps refusing this computer offers Pair again", async () => {
  const refused = {
    ...pi,
    link: {
      ...pi.link,
      connection: {
        enabled: true,
        state: "reconnecting" as const,
        attempt: 4,
        next_in: 8,
        reason: "100.64.0.7:7000: the other side closed the connection in the handshake",
        refused: true,
      },
    },
  };
  fake.hosts = [local, refused];
  await render(<HostsSection open onLeave={onLeave} />);
  const row = page.getByTestId("host-page-h_pi");
  await expect.element(row.getByText("The host keeps refusing this computer", { exact: false })).toBeVisible();
  await expect.element(row.getByText("The connection to the host dropped", { exact: false })).not.toBeInTheDocument();
  await row.getByRole("button", { name: "Pair again with pi" }).click();
  await expect
    .element(page.getByRole("dialog", { name: "Add a remote host" }).getByRole("radio", { name: "Pair with a code" }))
    .toBeChecked();
});

test("a server added again under another name says which host it is", async () => {
  fake.hosts = [
    local,
    { ...box, link: linkedLink },
    { ...box, id: "h_alias", name: "alias", link: { ...box.link, duplicate_of: "box" } },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  const row = page.getByTestId("host-page-h_alias");
  await expect.element(row.getByText("Already added")).toBeVisible();
  await expect.element(row.getByText("This host is already added as box.", { exact: false })).toBeVisible();
});

test("a server that speaks another version says which side to upgrade, and Try again connects again", async () => {
  const older = {
    ...pi,
    link: {
      ...pi.link,
      install: "upgrade" as const,
      upgrade_command: "curl -fsSL https://pinrail.dev/install.sh | sh -s -- --server",
      connection: { enabled: true, state: "incompatible" as const, newer: false },
    },
  };
  const newer = {
    ...pi,
    id: "h_new",
    name: "new",
    link: { ...pi.link, connection: { enabled: true, state: "incompatible" as const, newer: true } },
  };
  fake.hosts = [local, older, newer];
  await render(<HostsSection open onLeave={onLeave} />);
  const old = page.getByTestId("host-page-h_pi");
  await expect.element(old.getByText("This host has an older Pinrail", { exact: false })).toBeVisible();
  await old.getByRole("button", { name: "Connect to pi again" }).click();
  await openHost("new");
  const recent = page.getByTestId("host-page-h_new");
  await expect.element(recent.getByText("Update this app to connect to it.", { exact: false })).toBeVisible();
  await expect.element(recent.getByText("install.sh", { exact: false })).not.toBeInTheDocument();
  await recent.getByRole("button", { name: "Connect to new again" }).click();
  expect(fake.reconnected).toEqual(["h_pi", "h_new"]);
});

test("a route's port that is not a number is refused", async () => {
  fake.direct.h_box = found;
  fake.hosts = [local, { ...box, link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await openRoute();
  await page.getByRole("radio", { name: /100\.90\.142\.95/ }).click();
  await page.getByRole("button", { name: "Change port" }).click();
  await page.getByLabelText("Port").fill("4762o");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.element(page.getByText("The port must be a number from 1024 to 65535.")).toBeVisible();
  expect(fake.direct.h_box.direct).toBeNull();
});

test("a host that is added closes the dialog even when its first check fails", async () => {
  fake.hosts = [local];
  fake.failCheck = true;
  await render(<HostsSection open onLeave={onLeave} />);
  await page.getByRole("button", { name: "Add a remote host" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabelText("Destination").fill("deploy@stage.example.com");
  await dialog.getByRole("button", { name: "Add host" }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await expect.element(page.getByTestId("host-page-h_1")).toBeVisible();
});

test("the devices paired with a server are read again each time its page opens", async () => {
  fake.devices.h_box = [device("a1", "MacBook", true), device("b2", "Studio")];
  fake.hosts = [local, { ...box, link: linkedLink }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await manageDevices();
  const list = page.getByRole("list", { name: "Devices paired with box" });
  await expect.element(list.getByText("Studio")).toBeVisible();
  fake.devices.h_box = [...fake.devices.h_box, device("c3", "Laptop")];
  await openHost("This computer");
  await openHost("box");
  await manageDevices();
  await expect.element(list.getByText("Laptop")).toBeVisible();
});

test("a server's page shows its system, its version and its agents", async () => {
  fake.agents.h_box = [
    agent("claude-code", "Claude Code", "connected"),
    agent("gemini", "Gemini CLI", "absent", false),
  ];
  fake.hosts = [
    local,
    { ...box, link: { ...linkedLink, connection: { enabled: true, state: "ready", route: "ssh" } } },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  const view = page.getByTestId("host-page-h_box");
  await expect.element(view.getByRole("heading", { name: "box" })).toBeVisible();
  await expect.element(view.getByText("Linux x86_64")).toBeVisible();
  await expect.element(view.getByText("0.7.0, up to date", { exact: true })).toBeVisible();
  await expect.element(view.getByText("Connected over SSH", { exact: true })).toBeVisible();
  // only the agents found on the server
  const agents = view.getByRole("list", { name: "Agents on box" });
  await expect.element(agents.getByText("Connected", { exact: true })).toBeVisible();
  await expect.element(agents.getByText("Gemini CLI")).not.toBeInTheDocument();
});

test("a connected server shows its warnings without the setup steps", async () => {
  fake.agents.h_box = [agent("claude-code", "Claude Code", "connected")];
  fake.hosts = [local, { ...box, link: { ...linkedLink, probe: { ...probe, host_version: "0.7.0", linger: false } } }];
  await render(<HostsSection open onLeave={onLeave} />);
  await openHost("box");
  await expect.element(page.getByText("Agents on box stop when you log out of it.", { exact: false })).toBeVisible();
  await expect.element(page.getByText('export PATH="$HOME/.local/bin:$PATH"')).toBeVisible();
  await expect.element(page.getByRole("list", { name: "Setup steps" })).not.toBeInTheDocument();
});

test("a server's page shows the step it is at, with what that step needs", async () => {
  fake.hosts = [
    local,
    { ...box, link: notInstalled },
    { ...box, id: "h_pi", name: "pi", link: refused as Host["link"] },
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  const step = (name: string) => page.getByTestId(`host-step-${name}`);
  await openHost("box");
  await expect.element(step("login")).toHaveClass("is-done");
  await expect.element(step("pinrail")).toHaveClass("is-current");
  await expect.element(step("agents")).toHaveClass("is-pending");
  await expect.element(page.getByRole("button", { name: "Install Pinrail on box" })).toBeVisible();

  await openHost("pi");
  await expect.element(step("reach")).toHaveClass("is-failed");
  await expect.element(step("login")).toHaveClass("is-pending");
  await expect.element(page.getByRole("button", { name: "Try pi again" })).toBeVisible();
});

test("a server ready for agents offers to start one there", async () => {
  fake.agents.h_box = [agent("claude-code", "Claude Code", "connected")];
  fake.hosts = [local, { ...box, link: linkedLink }];
  const asked: unknown[] = [];
  const listen = (event: Event) => asked.push((event as CustomEvent).detail);
  window.addEventListener("pinrail:start-agent", listen);
  try {
    await render(<HostsSection open onLeave={onLeave} />);
    await openHost("box");
    await page.getByRole("button", { name: "New session" }).click();
    expect(asked).toEqual([{ host: "h_box" }]);
  } finally {
    window.removeEventListener("pinrail:start-agent", listen);
  }
});

test("Settings › Hosts opens at the server's page that a session asked for", async () => {
  fake.hosts = [local, { ...box, link: linkedLink }];
  openHostPage("h_box");
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByTestId("host-page-h_box")).toBeVisible();
  cleanup();
  // only once
  await render(<HostsSection open onLeave={onLeave} />);
  await expect.element(page.getByTestId("host-h_box")).toBeVisible();
});

test("the list marks each host with a dot for its state", async () => {
  const other = (name: string, link: Host["link"]) => ({ ...box, id: `h_${name}`, name, target: name, link });
  fake.hosts = [
    local,
    other("ready", { ...linkedLink, connection: { enabled: true, state: "ready", route: "ssh" } }),
    other("bare", notInstalled),
    other("gone", refused as Host["link"]),
    other("busy", { enabled: true, state: "checking" }),
  ];
  await render(<HostsSection open onLeave={onLeave} />);
  const mark = (id: string) => page.getByTestId(`host-${id}`).getByTestId("host-state-mark");
  await expect.element(mark("local")).toHaveAttribute("title", "Ready");
  await expect.element(mark("h_ready")).toHaveClass("is-ok");
  await expect.element(mark("h_ready")).toHaveAttribute("title", "Connected");
  await expect.element(mark("h_bare")).toHaveClass("is-warn");
  await expect.element(mark("h_gone")).toHaveClass("is-danger");
  await expect.element(mark("h_busy")).toHaveClass("is-neutral");
});

test("a host shows its system's icon until Change icon gives it another", async () => {
  fake.hosts = [local, { ...box, system: "linux" }];
  await render(<HostsSection open onLeave={onLeave} />);
  const icon = (id: string) =>
    page.getByTestId(`host-${id}`).element().querySelector(".host-icon")?.getAttribute("data-icon");
  await expect.element(page.getByTestId("host-h_box")).toBeVisible();
  expect([icon("local"), icon("h_box")]).toEqual(["laptop", "linux"]);

  await page.getByRole("button", { name: "More actions for box" }).click();
  await page.getByRole("menuitem", { name: "Change icon" }).click();
  const icons = page.getByRole("menu", { name: "Change icon" });
  await expect.element(icons.getByRole("menuitem", { name: "Windows" })).toBeVisible();
  await icons.getByRole("menuitem", { name: "GPU" }).click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await expect.poll(() => icon("h_box")).toBe("gpu");

  // with the keyboard: Rename, Change icon, and → into the submenu
  await page.getByRole("button", { name: "More actions for box" }).click();
  await userEvent.keyboard("{ArrowDown}{ArrowRight}");
  await expect.element(icons.getByRole("menuitem", { name: "Automatic" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => icon("h_box")).toBe("linux");

  // this computer has the menu too
  await openHost("This computer");
  await page.getByRole("button", { name: "More actions for This computer" }).click();
  await page.getByRole("menuitem", { name: "Change icon" }).hover();
  await icons.getByRole("menuitem", { name: "Home" }).click();
  await expect.poll(() => icon("local")).toBe("home");
});
