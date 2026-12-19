// The settings dialog against the fake core: a switch saves its setting.
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { ServerSettings } from "../../api/types";
import { core } from "../../testing/core";
import { cleanup, inAct, render } from "../../testing/render";
import { loadRenderer } from "@pinrail/terminal/view";
import { NotificationsSection } from "./NotificationsSection";
import { SettingsDialog, type SettingsSection } from "./SettingsDialog";
import "../../theme.css";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

beforeEach(async () => {
  await page.viewport(1024, 720);
});

afterEach(() => {
  cleanup();
  core.reset();
});

const served = {
  appearance: {
    theme: "system",
    dark_theme: "dark",
    light_theme: "light",
    text_size: "default",
    tables: "bordered",
    table_width: "fit",
    element_tiles: false,
  },
  sidebar: { open: true },
  close_window: "hide",
  menu_bar_icon: true,
  notifications: { enabled: true, paused_until: null, sound: true, muted_plugins: [] },
  shortcut: { global: "", global_opens: "oldest" },
  plugins: {},
  port: 4747,
} as unknown as ServerSettings;

/** The dialog on `section`, against a core that saves each change. */
function DialogTest({ initial }: { initial: SettingsSection }) {
  const [section, setSection] = useState(initial);
  return <SettingsDialog open section={section} onSection={setSection} onClose={() => {}} />;
}

async function open(section: SettingsSection, plugins: unknown[] = []) {
  core.answer("settings", served);
  // the core answers with the settings as they are after the change
  core.answer("patchSettings", (body: unknown) => ({ ...served, ...(body as object) }));
  core.answer("listReviews", { reviews: [], total: 0 });
  core.answer("plugins", { plugins });
  core.answer("catalog", { plugins: [] });
  core.answer("projects", {
    projects: [{ id: "p1", name: "Pinrail", repos: [{ repo: "forgeplane/pinrail" }] }],
    loose: [{ repo: "acme/site" }],
    workspaces: [
      { id: "w1", name: "Personal", default: true, notify: "all" },
      { id: "w2", name: "Studio", notify: "none" },
    ],
  });
  await render(<DialogTest initial={section} />);
}

const lastPatch = () => core.calls("patchSettings").at(-1)?.[0];

test("all settings pages fit at full height and remain reachable in a short window", async () => {
  await open("general");
  const rail = document.querySelector(".settings-links")!;
  const system = page.getByRole("group", { name: "System" });
  const about = system.getByRole("button", { name: "About" });
  await document.fonts.ready;
  expect(rail.scrollHeight).toBe(rail.clientHeight);
  await page.viewport(1024, 480);
  await about.click();
  expect(rail.scrollTop).toBeGreaterThan(0);
  expect(about.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(rail.getBoundingClientRect().bottom);
});

describe("settings search", () => {
  const search = () => page.getByRole("searchbox", { name: "Search settings" });
  const result = (name: string) => page.getByRole("navigation").getByRole("button", { name, exact: true });
  test("every indexed result highlights one target and every control row is indexed", async () => {
    await open("general");
    const nav = page.getByRole("navigation");
    const pages = Array.from(nav.element().querySelectorAll(".settings-links button"), (button) => button.textContent!);
    expect(pages.length).toBeGreaterThan(0);
    for (const name of pages) {
      // The page name matches every entry on that page.
      await search().fill(name);
      const group = nav.getByRole("group", { name, exact: true }).element();
      const indexed = new Set<string>();
      for (const button of group.querySelectorAll("button")) {
        await inAct(() => button.click());
        const body = page.getByTestId("settings-body").element();
        expect(body.querySelector("h2")?.textContent).toBe(name);
        const found = body.querySelectorAll<HTMLElement>(".setting-found");
        expect(found, name + " / " + button.textContent).toHaveLength(1);
        indexed.add(found[0].dataset.setting!);
      }
      for (const row of document.querySelectorAll<HTMLElement>(".settings-row:has(.settings-control)")) {
        expect(indexed, name).toContain(row.dataset.setting);
      }
    }
  });

  test("finds rows across pages, opens one and highlights it without changing settings", async () => {
    await open("general");
    await userEvent.keyboard("/");
    await expect.element(search()).toHaveFocus();
    await search().fill("Review");
    await expect.element(result("Opening a review")).toBeVisible();
    await expect.element(result("Keep reviews for")).toBeVisible();
    await expect.element(result("Files sent with reviews")).toBeVisible();
    const results = document.querySelector(".settings-results")!;
    result("Keep reviews for").element().scrollIntoView({ block: "center" });
    const position = results.scrollTop;
    expect(position).toBeGreaterThan(0);
    await result("Keep reviews for").click();
    expect(results.scrollTop).toBe(position);
    await expect.element(search()).toHaveValue("Review");
    await expect.element(result("Keep reviews for")).toHaveAttribute("aria-current", "true");
    await expect.element(page.getByTestId("settings-body").getByRole("heading", { name: "Data" })).toBeVisible();
    expect(document.querySelector(".setting-found")?.getAttribute("data-setting")).toBe("Keep reviews for");
    await result("Opening a review").click();
    expect(document.querySelector(".setting-found")?.getAttribute("data-setting")).toBe("Opening a review");
    await result("Clear search").click();
    await expect.element(search()).toHaveValue("");
    await expect.element(search()).toHaveFocus();
    await expect.element(result("General")).toHaveAttribute("aria-current", "page");
    await expect.element(result("Clear search")).not.toBeInTheDocument();
    expect(lastPatch()).toBeUndefined();
  });

  test("clears an empty result set on Escape and jumps within the current page with Enter", async () => {
    await open("notifications");
    await search().fill("nonexistent option");
    await expect.element(page.getByText("No matching settings")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(search()).toHaveValue("");
    await search().fill("comments inbox");
    await userEvent.keyboard("{Enter}");
    expect(document.querySelector(".setting-found")?.getAttribute("data-setting")).toBe("Comments");
    expect(page.getByTestId("settings-body").element().scrollTop).toBeGreaterThan(0);
  });

  test("prefers an exact label and lets the arrow keys move through matches", async () => {
    await open("general");
    await search().fill("port");
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(result("Port")).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(search()).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(document.querySelector(".setting-found")?.getAttribute("data-setting")).toBe("Port");
  });

  test("highlights the System notifications row rather than its group heading", async () => {
    await open("general");
    await search().fill("System notifications");
    await result("System notifications").click();
    expect(document.querySelector(".setting-found .settings-label")?.textContent).toBe("System notifications");
  });

  test("reveals the notification control in the matching workspace tab", async () => {
    await open("general");
    await search().fill("studio notify");
    await page.getByRole("button", { name: /Studio Notify/ }).click();
    await expect.element(page.getByRole("switch", { name: /Notify about Studio/ })).toBeVisible();
    expect(document.querySelector(".setting-found")?.getAttribute("data-setting")).toBe("workspace-notify:w2");
    await page.getByRole("tab", { name: /Personal/ }).click();
    await expect.element(page.getByRole("switch", { name: /Notify about Personal/ })).toBeVisible();
    await page.getByRole("button", { name: /Studio Notify/ }).click();
    expect(document.querySelector(".setting-found")?.getAttribute("data-setting")).toBe("workspace-notify:w2");
    expect(lastPatch()).toBeUndefined();
  });

  test("opens installed plugin details and finds a setting by its description", async () => {
    await open("general", [
      {
        name: "example",
        title: "Example",
        usable: true,
        version: "1.0",
        path: "/example",
        settings_schema: {
          properties: {
            compact: { type: "boolean", title: "Compact view", description: "Reduce whitespace", default: false },
          },
        },
      },
    ]);
    await search().fill("whitespace");
    await page.getByRole("button", { name: /Compact view/ }).click();
    await expect.element(page.getByRole("switch", { name: "Compact view" })).toBeVisible();
    expect(document.querySelector(".setting-found")?.getAttribute("data-setting")).toBe("property:example:compact");
    await page.getByRole("button", { name: "Details of example" }).click();
    await expect.element(page.getByRole("switch", { name: "Compact view" })).not.toBeInTheDocument();
    await page.getByRole("button", { name: /Compact view/ }).click();
    expect(document.querySelector(".setting-found")?.getAttribute("data-setting")).toBe("property:example:compact");
  });
});

describe("the notifications section", () => {
  test("an inbox switch saves the inbox setting", async () => {
    await open("notifications");
    const comments = page.getByRole("switch", { name: "Comments in the inbox" });
    await expect.element(comments).toBeChecked();
    await expect.element(page.getByRole("switch", { name: "Other changes in the inbox" })).not.toBeChecked();
    await comments.click();
    await expect.element(comments).not.toBeChecked();
    await vi.waitFor(() => expect(lastPatch()).toEqual({ inbox: { show: { item_commented: false } } }));
    // a kind off in the inbox is never announced
    await expect.element(page.getByRole("switch", { name: "Comments as a system notification" })).toBeDisabled();
  });

  test("a system switch saves its announce setting, and what waits is always in the inbox", async () => {
    await open("notifications");
    await expect.element(page.getByRole("switch", { name: "Reviews as a system notification" })).toBeChecked();
    await expect.element(page.getByRole("switch", { name: "Reviews in the inbox" })).not.toBeInTheDocument();
    const finished = page.getByRole("switch", { name: "Agent finished as a system notification" });
    await expect.element(finished).not.toBeChecked();
    await finished.click();
    await vi.waitFor(() => expect(lastPatch()).toEqual({ notifications: { announce: { agent_finished: true } } }));
  });

  test("a project or repository is muted and unmuted", async () => {
    await open("notifications");
    await expect.element(page.getByText("None muted")).toBeVisible();
    await page.getByRole("button", { name: "Mute" }).click();
    await page.getByRole("menuitemcheckbox", { name: "acme/site" }).click();
    await vi.waitFor(() => expect(lastPatch()).toEqual({ inbox: { muted_repos: ["acme/site"] } }));
    // the menu stays open for more picks until Esc
    await userEvent.keyboard("{Escape}");
    const unmute = page.getByRole("button", { name: "Unmute acme/site" });
    await unmute.click();
    await vi.waitFor(() => expect(lastPatch()).toEqual({ inbox: { muted_repos: [] } }));
    await expect.element(page.getByText("None muted")).toBeVisible();
  });

  test("the mute menu closes on a click outside it, and Esc closes it and not Settings", async () => {
    const onClose = vi.fn();
    core.answer("settings", served);
    core.answer("projects", { projects: [], loose: [{ repo: "acme/site" }] });
    await render(<SettingsDialog open section="notifications" onSection={() => {}} onClose={onClose} />);
    const menu = page.getByRole("menu", { name: "Project or repository" });
    await page.getByRole("button", { name: "Mute" }).click();
    await expect.element(menu).toBeVisible();
    await page.getByRole("heading", { name: "Notifications" }).click();
    await expect.element(menu).not.toBeInTheDocument();

    await page.getByRole("button", { name: "Mute" }).click();
    await expect.element(menu).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(menu).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  test("the pause, the quiet hours and the sound are here, not in General or Work items", async () => {
    await open("notifications");
    await expect.element(page.getByRole("button", { name: "Pause notifications" })).toBeVisible();
    await expect.element(page.getByRole("switch", { name: "Sound" })).toBeVisible();
    await page.getByRole("switch", { name: "Quiet hours" }).click();
    await vi.waitFor(() =>
      expect(lastPatch()).toEqual({ notifications: { quiet_hours: { from: "22:00", to: "07:00" } } }),
    );
    await expect.element(page.getByLabelText("Quiet from")).toHaveValue("22:00");
    cleanup();

    await open("general");
    await expect.element(page.getByRole("heading", { name: "General" })).toBeVisible();
    expect(page.getByRole("button", { name: "Pause notifications" }).query()).toBeNull();
    cleanup();

    await open("items");
    await expect.element(page.getByRole("heading", { name: "Work items" })).toBeVisible();
    expect(page.getByRole("switch", { name: /Comments/ }).query()).toBeNull();
  });

  test("a late list of projects does not replace a newer one", async () => {
    const held: ((listing: unknown) => void)[] = [];
    core.answer("settings", { ...served, inbox: { muted_repos: ["project:p1"] } });
    core.answer("projects", () => new Promise((resolve) => held.push(resolve)));
    const probe: { setOpen?: (open: boolean) => void } = {};
    function Section() {
      const [open, setOpen] = useState(true);
      useEffect(() => {
        probe.setOpen = setOpen;
      }, []);
      return <NotificationsSection open={open} />;
    }
    await render(<Section />);
    // Settings closes and opens again before the first list arrives
    await inAct(() => probe.setOpen!(false));
    await inAct(() => probe.setOpen!(true));
    await vi.waitFor(() => expect(held.length).toBeGreaterThan(1));
    // the newest answer comes first, then the older ones
    const listing = (name: string) => ({ projects: [{ id: "p1", name, repos: [] }], loose: [] });
    held.at(-1)!(listing("New name"));
    await expect.element(page.getByRole("button", { name: "Unmute New name" })).toBeVisible();
    held.slice(0, -1).forEach((resolve) => resolve(listing("Old name")));
    await new Promise((r) => setTimeout(r, 50));
    await expect.element(page.getByRole("button", { name: "Unmute New name" })).toBeVisible();
  });
});

describe("quitting with agents or terminals running", () => {
  test("is chosen in General", async () => {
    await open("general");
    const choices = page.getByRole("radiogroup", { name: "Quitting with agents or terminals running" });
    await expect.element(choices.getByRole("radio", { name: "Ask" })).toBeChecked();
    await choices.getByRole("radio", { name: "Stop them" }).click();
    await vi.waitFor(() => expect(lastPatch()).toEqual({ runtime: { on_quit: "stop" } }));
    await expect
      .element(page.getByText("Pinrail stops the agents and closes every terminal, then quits."))
      .toBeVisible();
  });
});

describe("the terminal section", () => {
  test("names the renderer once a terminal has loaded it", async () => {
    await open("terminal");
    await expect.element(page.getByText(/Automatic uses libghostty/)).toBeVisible();
    await loadRenderer(["xterm"], {
      xterm: async () => ({ id: "xterm", load: async () => {}, create: () => ({}) as never }),
    });
    await expect.element(page.getByText(/In use: xterm\.js\./)).toBeVisible();
  });
});
