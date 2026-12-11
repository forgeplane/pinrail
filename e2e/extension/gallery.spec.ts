// A screenshot of every screen of the extension, in light and dark, at a
// side panel's width, for a person or a reviewer to look at. It runs only
// with GALLERY set to the folder to save them in:
//
//   GALLERY=/tmp/gallery npx playwright test -c extension.config.ts gallery

import type { Page } from "@playwright/test";
import { pinrail, startWaiter } from "../helpers/pinrail";
import { loadState } from "../helpers/state";
import { expect, test } from "./fixtures";
import { pairedPanel } from "./pairing";

const gallery = process.env.GALLERY;
const ALL = [
  "sessions:read",
  "sessions:message",
  "sessions:files",
  "browser:link",
  "terminals:attach",
  "questions:answer",
  "runs:control",
  "items:write",
];

/** Starts a session as an agent's first status in a repository does. */
async function started(id: string, text: string, repo = "acme/shop") {
  const { url } = loadState();
  await fetch(`${url}/api/v1/sessions/claude-code/${id}/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "start", text, origin: { repo } }),
  });
}

/** Stands in for the live run and terminal of every session on `panel`. */
async function standInTerminal(panel: Page) {
  const run = {
    id: "run_1",
    host: "local",
    agent: "claude-code",
    state: "running",
    terminal: "local:t_1",
    folder: "/work/shop",
    started_at: new Date().toISOString(),
    session: null,
  };
  await panel.route(/\/api\/v1\/runs\?/, (route) => route.fulfill({ json: { runs: [run] } }));
  await panel.route(/\/api\/v1\/terminals\/[^/]+\/tickets/, (route) => route.fulfill({ json: { ticket: "t" } }));
  await panel.routeWebSocket(/\/api\/v1\/terminals\/[^/]+\/attach/, (ws) => {
    ws.send(JSON.stringify({ t: "hello", v: 1, role: "observer", cols: 54, rows: 30 }));
    ws.send(JSON.stringify({ t: "snapshot_begin", format: "vt", cols: 54, rows: 30, cut: 0 }));
    const screen = [
      "\x1b[38;5;208m✻\x1b[0m \x1b[1mWelcome to Claude Code\x1b[0m",
      "",
      "\x1b[2m> Fix the checkout button's colour\x1b[0m",
      "",
      "\x1b[38;5;75m●\x1b[0m Read(src/Checkout.tsx)",
      "\x1b[38;5;75m●\x1b[0m Update(src/Checkout.tsx)",
      "  \x1b[32m+ background: var(--brand);\x1b[0m",
      "  \x1b[31m- background: #5b5fc7;\x1b[0m",
      "",
      "\x1b[1m>\x1b[0m ",
    ].join("\r\n");
    ws.send(Buffer.concat([Buffer.from([0x02]), Buffer.from(screen)]));
    ws.send(JSON.stringify({ t: "snapshot_end" }));
  });
}

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme}`, () => {
    test.use({ scheme, granted: ["debugger", "<all_urls>"] });
    test.skip(!gallery, "set GALLERY to take the screenshots");

    test(`every screen of the side panel, ${scheme}`, async ({ context, worker, extensionId, site }) => {
      test.setTimeout(180_000);
      const shot = (page: Page, name: string) => page.screenshot({ path: `${gallery}/${scheme}-${name}.png` });
      const stamp = Date.now();
      // the two runs share a core: each names its sessions its own way
      const [shop, footer, checkout] =
        scheme === "light"
          ? ["Deploy the shop to staging", "Tidy the footer links", "Fix the checkout button's colour"]
          : ["Release the shop", "Shorten the footer", "Fix the checkout button's contrast"];

      // offline, then the first connection
      const offline = await context.newPage();
      await offline.setViewportSize({ width: 400, height: 720 });
      await worker.evaluate(() => chrome.storage.local.set({ port: 9 }));
      await offline.goto(`chrome-extension://${extensionId}/panel.html`);
      await expect(offline.getByText("Pinrail is not running on port 9.").first()).toBeVisible();
      await shot(offline, "01-offline");
      await offline.close();

      // sessions in each state
      await started(`g-idle-${stamp}`, footer);
      await started(`g-work-${stamp}`, checkout);
      const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: `g-ask-${stamp}` };
      expect(pinrail(["status", "--start", shop], { env }).code).toBe(0);
      const asking = startWaiter(
        [
          "ask",
          "Deploy to staging or production?",
          "--choice",
          "staging",
          "--choice",
          "production",
          "--recommend",
          "staging",
          "--context",
          "The release notes PR is still open.",
          "--ask",
          "Keep the old URL for a release?",
          "--yes-no",
        ],
        env,
      );

      const panel = await pairedPanel(context, worker, extensionId, ALL, async (page) => {
        await page.goto(`chrome-extension://${extensionId}/panel.html`);
        await expect(page.getByRole("button", { name: "Connect to Pinrail" })).toBeVisible();
        await shot(page, "02-connect");
        await standInTerminal(page);
      });
      await expect(panel.getByRole("button", { name: new RegExp(shop) })).toBeVisible();
      await shot(panel, "03-sessions");

      // a question waiting
      await panel.getByRole("button", { name: new RegExp(shop) }).click();
      await panel.getByRole("tab", { name: "Thread" }).click();
      await expect(panel.getByRole("form", { name: /Question/ })).toBeVisible();
      await shot(panel, "04-question");
      // beside a page, whose share row keeps its plain look under the banner
      const beside = await context.newPage();
      await beside.goto(`${site.url}/shop.html`);
      await beside.bringToFront();
      await expect(panel.getByRole("button", { name: "Share this tab" })).toBeVisible();
      await shot(panel, "04-question-beside-page");
      await beside.close();
      asking.proc.kill();

      // the terminal
      await panel.getByRole("tab", { name: "Terminal" }).click();
      await expect(panel.getByTestId("terminal-bar")).toBeVisible();
      await panel.waitForTimeout(500);
      await shot(panel, "05-terminal");

      // picks on the shop page
      await panel.getByRole("button", { name: "All sessions" }).click();
      await panel.getByRole("button", { name: new RegExp(checkout.replace("'", ".")) }).click();
      await panel.getByRole("tab", { name: "Thread" }).click();
      const page = await context.newPage();
      await page.goto(`${site.url}/shop.html`);
      await page.bringToFront();
      // each pick puts its pill in the message, where the person writes around it
      const box = panel.getByRole("textbox", { name: "Message to the agent" });
      const type = async (text: string) => {
        await box.click();
        await box.press("End");
        await box.pressSequentially(text);
      };
      await type("Use the brand colour on");
      await panel.getByRole("button", { name: "Pick" }).click();
      await page.locator("button.checkout").hover();
      await page.screenshot({ path: `${gallery}/${scheme}-06-picker-overlay.png` });
      await page.locator("button.checkout").click();
      await expect(box.getByLabel(/^Pick 1:/)).toBeVisible();
      await type("and make");
      await panel.getByRole("button", { name: "Pick" }).click();
      await page.locator("h1").click();
      await expect(box.getByLabel(/^Pick 2:/)).toBeVisible();
      await type("larger.");
      await shot(panel, "07-picks");
      await panel.getByRole("button", { name: "Send" }).click();
      await expect(panel.getByRole("tab", { name: "Picks" })).toBeVisible();
      await page.bringToFront();
      await page.evaluate(() => {
        document.querySelector<HTMLElement>("button.checkout")!.style.background = "#e5484d";
      });
      await page.screenshot({ path: `${gallery}/${scheme}-08-markers.png` });
      await panel.getByRole("tab", { name: "Picks" }).click();
      await panel.getByRole("region", { name: "Sent picks" }).getByRole("button", { name: "Check again" }).click();
      // the pictures need Chrome's capture permission, which only EXTENSION_CAPTURES builds hold
      if (process.env.EXTENSION_CAPTURES) await expect(panel.getByRole("img", { name: "Pick 1 now" })).toBeVisible();
      else await expect(panel.getByTestId("sent-pick").first()).toBeVisible();
      await expect(panel.getByRole("button", { name: "Check again" })).toBeEnabled();
      await shot(panel, "09-sent-picks");

      // sharing the tab
      await panel.getByRole("button", { name: "Share this tab" }).click();
      await shot(panel, "10-share-ask");
      await panel.getByRole("button", { name: "Share and reload" }).click();
      await expect(panel.getByLabel("Shared tab")).toBeVisible();
      await panel.waitForTimeout(500);
      await shot(panel, "11-shared");

      // forms
      await panel.getByRole("button", { name: "Add work item" }).click();
      await shot(panel, "12-add-item");
      await panel.getByRole("button", { name: "Cancel" }).click();
      await panel.getByRole("button", { name: "All sessions" }).click();
      await panel.getByRole("button", { name: "New session" }).click();
      await shot(panel, "13-new-session");
      await panel.getByRole("button", { name: "Agent", exact: true }).click();
      await shot(panel, "13-new-session-agent");
      await panel.keyboard.press("Escape");
      await panel.getByRole("button", { name: "Folder", exact: true }).click();
      await shot(panel, "13-new-session-folder");
      await panel.keyboard.press("Escape");

      const options = await context.newPage();
      await options.setViewportSize({ width: 640, height: 400 });
      await options.goto(`chrome-extension://${extensionId}/options.html`);
      await shot(options, "14-options");
    });
  });
}
