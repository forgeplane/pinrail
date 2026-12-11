import { expect, test } from "../fixtures";
import { core, corePort, frames, settingsDialog, settingsSection } from "../helpers";

// a route handler may still be reading a response when the test ends, and
// closing the page disposes it: such a handler's error is not the test's
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const served = async (request: import("@playwright/test").APIRequestContext) =>
  (await request.get(`${core}/api/v1/settings`)).json();

test("keep-days is chosen from the menu and read back from the core", async ({ page }) => {
  await page.goto("/#/");
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settingsDialog(page)).toBeVisible();
  await settingsSection(page, "Data").click();

  const menu = page.getByRole("button", { name: "Keep reviews for" });
  await expect(menu).toContainText("Forever");
  await menu.click();
  await page.getByRole("option", { name: "90 days" }).click();
  await expect(menu).toContainText("90 days");
  await expect.poll(async () => (await served(page.request)).history.keep_days).toBe(90);

  await menu.click();
  await page.getByRole("option", { name: "Forever" }).click();
  await expect.poll(async () => (await served(page.request)).history.keep_days).toBeNull();
});

test("the port is stored for the next start and the row says the server has not moved", async ({ page }) => {
  await page.goto("/#/");
  await page.keyboard.press("ControlOrMeta+,");
  await settingsSection(page, "Data").click();

  // the field shows the stored port, which is where the next start listens;
  // the test core was started on another one by hand, so the row says so
  const stored = (await served(page.request)).port;
  const field = page.getByRole("spinbutton", { name: "Port" });
  await expect(field).toHaveValue(String(stored));
  await field.fill("4811");
  await field.press("Enter");
  await expect.poll(async () => (await served(page.request)).port).toBe(4811);
  await expect(settingsDialog(page)).toContainText(
    `Takes effect when Pinrail starts next; until then the server stays on ${corePort}`,
  );

  // out of range is not sent, and the field goes back to what is stored
  await field.fill("80");
  await field.press("Enter");
  await expect(field).toHaveValue("4811");
  expect((await served(page.request)).port).toBe(4811);

  await field.fill(String(stored));
  await field.press("Enter");
  await expect.poll(async () => (await served(page.request)).port).toBe(stored);
});

test("an older settings answer that arrives last does not undo a newer change", async ({ page }) => {
  // two changes in a row: the answer to the first, held up, must not put
  // back the second's setting when it finally lands
  await page.request.patch(`${core}/api/v1/settings`, { data: { notifications: { enabled: true, sound: true } } });
  let held = false;
  await page.route(`${core}/api/v1/settings`, async (route) => {
    if (route.request().method() === "PATCH" && !held) {
      held = true;
      const response = await route.fetch();
      await new Promise((r) => setTimeout(r, 1000));
      return route.fulfill({ response });
    }
    return route.continue();
  });
  await page.goto("/#/");
  await page.keyboard.press("ControlOrMeta+,");
  await expect(settingsDialog(page)).toBeVisible();
  await settingsSection(page, "Notifications").click();

  const sound = page.getByRole("switch", { name: "Sound" });
  const notifications = page.getByRole("switch", { name: "System notifications" });
  const answered: Promise<unknown>[] = [];
  page.on("response", (r) => {
    if (r.request().method() === "PATCH" && r.url() === `${core}/api/v1/settings`) answered.push(r.finished());
  });
  await sound.click();
  await notifications.click();
  // once both answers, the held one last, have been read
  await expect.poll(() => answered.length).toBe(2);
  await Promise.all(answered);
  await frames(page);
  await expect(notifications, "the older answer turned notifications back on").toHaveAttribute("aria-checked", "false");
  expect((await served(page.request)).notifications.enabled).toBe(false);

  await page.request.patch(`${core}/api/v1/settings`, { data: { notifications: { enabled: true, sound: true } } });
});

test("Install the CLI adds its folder to the PATH in the shell's file", async ({ page }) => {
  await page.goto("/#/");
  await page.getByRole("main").waitFor();
  // the browser build has no native side, so the test answers its calls
  await page.evaluate(() => {
    const w = window as unknown as Record<string, unknown>;
    const calls: string[] = [];
    w.__calls = calls;
    let onPath = false;
    const link = "/Users/you/.local/bin/pinrail";
    const cli = () => ({
      mode: "link",
      bundled: "/Applications/Pinrail.app/Contents/MacOS/pinrail",
      link,
      installed: true,
      outdated: false,
      occupied_by: null,
      runs: onPath ? link : null,
      dir_on_path: onPath,
      warning: null,
      profile: "/Users/you/.config/fish/config.fish",
      profile_line: 'fish_add_path "$HOME/.local/bin"',
    });
    w.__TAURI_INTERNALS__ = {
      invoke: async (command: string) => {
        calls.push(command);
        if (command === "cli_status") return cli();
        if (command === "add_cli_to_path") {
          onPath = true;
          return cli();
        }
        throw new Error(`${command} is not answered here`);
      },
    };
  });
  await page.keyboard.press("ControlOrMeta+,");
  await settingsSection(page, "Data").click();
  const dialog = settingsDialog(page);
  // the line in the shell's own syntax, and the file it goes in
  await expect(dialog).toContainText('fish_add_path "$HOME/.local/bin"');
  await dialog.getByRole("button", { name: "Add it to ~/.config/fish/config.fish" }).click();
  await expect(dialog).toContainText("Open a new terminal to use it");
  await expect(dialog.getByRole("button", { name: /^Add it to/ })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __calls: string[] }).__calls)).toContain("add_cli_to_path");
});
