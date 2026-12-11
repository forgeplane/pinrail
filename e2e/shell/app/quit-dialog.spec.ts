// The dialog the app shows when the person quits while agents run in
// Pinrail: the app asks through an event, and the dialog answers with the
// app's quit command.

import { expect, test, type Page } from "../fixtures";

type Running = { agent: string; title: string | null; folder: string };

/** Stands in for the app's shell before the page loads: it answers the
 *  server's address, keeps what the page listens to, records each quit, and
 *  refuses the first quit when `refuseFirst` is set. */
async function inApp(page: Page, refuseFirst = false) {
  await page.addInitScript((refuseFirst) => {
    const w = window as unknown as Record<string, unknown>;
    const callbacks = new Map<number, (event: unknown) => void>();
    const listeners: { event: string; handler: number }[] = [];
    const quits: unknown[] = [];
    let next = 1;
    w.__quits = quits;
    w.__listening = (event: string) => listeners.some((l) => l.event === event);
    w.__emit = (event: string, payload: unknown) => {
      for (const l of listeners) if (l.event === event) callbacks.get(l.handler)?.({ event, id: l.handler, payload });
    };
    w.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    w.__TAURI_INTERNALS__ = {
      transformCallback: (callback: (event: unknown) => void) => {
        const id = next++;
        callbacks.set(id, callback);
        return id;
      },
      invoke: async (command: string, args?: Record<string, unknown>) => {
        switch (command) {
          case "server_url":
            return w.__PINRAIL_SERVER__;
          case "plugin:event|listen":
            listeners.push({ event: args!.event as string, handler: args!.handler as number });
            return listeners.length;
          case "quit":
            quits.push(args);
            if (refuseFirst && quits.length === 1) throw new Error("The agents could not be stopped.");
            return null;
          case "update_status":
            return { state: "unavailable" };
          default:
            return null;
        }
      },
    };
  }, refuseFirst);
  await page.goto("/#/");
  await expect(page.getByText("Connected", { exact: true })).toBeVisible();
}

const RUNNING: Running[] = [
  { agent: "claude-code", title: "Fix the login", folder: "/work/api" },
  { agent: "codex", title: null, folder: "/work/web" },
];

/** Asks to quit as the app does, once the page listens for it. */
async function ask(page: Page, running = RUNNING) {
  await page.waitForFunction(() =>
    (window as unknown as { __listening: (e: string) => boolean }).__listening("pinrail:quit-asked"),
  );
  await page.evaluate(
    (running) =>
      (window as unknown as { __emit: (e: string, p: unknown) => void }).__emit("pinrail:quit-asked", { running }),
    running,
  );
}

const quits = (page: Page) => page.evaluate(() => (window as unknown as { __quits: unknown[] }).__quits);
const dialog = (page: Page) => page.getByRole("dialog", { name: "Quit Pinrail?" });

test("quitting with agents running lists them, and Cancel keeps Pinrail open", async ({ page }) => {
  await inApp(page);
  await ask(page);
  await expect(dialog(page)).toContainText("2 agents are running. They keep running after Pinrail quits");
  const agents = dialog(page).getByRole("list", { name: "Running agents" }).getByRole("listitem");
  await expect(agents).toHaveText([/Fix the login\s*api/, /Codex session\s*web/]);
  // Quit, which leaves them running, is the default
  await expect(dialog(page).getByRole("button", { name: "Quit", exact: true })).toBeFocused();

  await dialog(page).getByRole("button", { name: "Cancel" }).click();
  await expect(dialog(page)).toHaveCount(0);
  expect(await quits(page)).toEqual([]);
});

test("Quit leaves the agents running, and Stop agents and quit with Do not ask again remembers it", async ({
  page,
}) => {
  await inApp(page);
  await ask(page, RUNNING.slice(0, 1));
  await expect(dialog(page)).toContainText("1 agent is running.");
  await dialog(page).getByRole("button", { name: "Quit", exact: true }).click();
  await expect.poll(() => quits(page)).toEqual([{ stop: false, remember: false }]);

  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
  await ask(page);
  await dialog(page).getByRole("checkbox", { name: "Do not ask again" }).click();
  await dialog(page).getByRole("button", { name: "Stop agents and quit" }).click();
  await expect
    .poll(() => quits(page))
    .toEqual([
      { stop: false, remember: false },
      { stop: true, remember: true },
    ]);
});

test("a quit that fails says why, and the dialog stays to try again", async ({ page }) => {
  await inApp(page, true);
  await ask(page);
  await dialog(page).getByRole("button", { name: "Stop agents and quit" }).click();
  await expect(dialog(page)).toContainText("The agents could not be stopped.");
  await dialog(page).getByRole("button", { name: "Stop agents and quit" }).click();
  await expect.poll(async () => (await quits(page)).length).toBe(2);
});
