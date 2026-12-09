// Picks go to the agent in the person's message, as pills in the text that
// reach the agent as tags, and in full for `pinrail browser picks`.

import fs from "node:fs";
import { pinrail } from "../helpers/pinrail";
import { loadState } from "../helpers/state";
import { expect, test } from "./fixtures";
import { pairedPanel } from "./pairing";

const shots = process.env.PANEL_SHOTS;
const SCOPES = ["sessions:read", "sessions:message", "sessions:files", "browser:link"];

test("picked elements go to the agent with a message, and in full for the CLI", async ({
  context,
  worker,
  extensionId,
  site,
}) => {
  const agentSession = `picks-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", "Polish the settings page"], { env }).code).toBe(0);
  const panel = await pairedPanel(context, worker, extensionId, SCOPES);
  await panel.getByRole("button", { name: /Polish the settings page/ }).click();

  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html`);
  await page.bringToFront();
  const box = panel.getByRole("textbox", { name: "Message to the agent" });
  /** Picks the element in the page, which puts its pill at the caret. */
  const pick = async (selector: string) => {
    await panel.getByRole("button", { name: "Pick" }).click();
    await expect(page.locator("pinrail-picker")).toBeAttached();
    await page.locator(selector).click();
    await expect(page.locator("pinrail-picker")).not.toBeAttached();
  };
  /** Types at the end of the message. */
  const type = async (text: string) => {
    await box.click();
    await box.press("End");
    await box.pressSequentially(text);
  };

  await type("Make");
  await pick("button.save");
  await expect(box.getByLabel("Pick 1: button.save")).toBeVisible();
  await type("the primary style, and");
  await pick("input.search");
  await type("wider");
  // a pill deleted from the message takes its pick with it
  await pick("div.filters");
  await expect(box.getByLabel(/^Pick 3:/)).toBeVisible();
  await box.click();
  await panel.keyboard.press("End");
  await panel.keyboard.press("Backspace");
  await panel.keyboard.press("Backspace");
  await expect(box.getByLabel(/^Pick 3:/)).toHaveCount(0);
  await expect
    .poll(() =>
      worker.evaluate(async () =>
        ((await chrome.storage.session.get("batch")).batch as { number: number }[]).map((b) => b.number),
      ),
    )
    .toEqual([1, 2]);
  if (shots) await panel.screenshot({ path: `${shots}/panel-picks.png` });
  await panel.getByRole("button", { name: "Send" }).click();

  await expect(box).toHaveText("");
  // Chrome captures a tab only with the person's permission, which a test
  // cannot give; EXTENSION_CAPTURES runs a build that holds it
  const captures = !!process.env.EXTENSION_CAPTURES;
  if (!captures) await expect(panel.getByRole("status").filter({ hasText: "without a screenshot" })).toBeVisible();
  const message = panel.getByTestId("sent-message");
  await expect(message.getByLabel("Pick 1: button.save")).toBeVisible();
  await expect(message.getByLabel("Pick 2: input.search")).toBeVisible();
  if (shots) await panel.screenshot({ path: `${shots}/panel-picks-sent.png` });

  const delivered = pinrail(["status", "Reading the feedback"], { env });
  const text: string = JSON.parse(delivered.stdout).messages[0].text;
  // each pick names its page; the tab is not shared, so the tags name no tab
  expect(text).toMatch(
    /^Make <pinrail-pick n="1" label="button\.save" url="[^"]+">button\.save<\/pinrail-pick> the primary style, and <pinrail-pick n="2" label="input\.search" url="[^"]+">input\.search<\/pinrail-pick> wider/,
  );
  expect(text).not.toContain("Picked on");
  const shot = /\/[^\s"\\]+\/feedback-\d+\.png/.exec(delivered.stdout)?.[0];
  expect(!!shot).toBe(captures);
  if (shot && shots) fs.copyFileSync(shot, `${shots}/feedback-annotated.png`);

  const { url } = loadState();
  const recorded = await (await fetch(`${url}/api/v1/sessions/claude-code/${agentSession}/browser/picks`)).json();
  expect(recorded.picks).toHaveLength(2);
  expect(recorded.picks[0]).toMatchObject({ number: 1, selector: "button.save" });
  expect(typeof recorded.picks[0].tab_id).toBe("number");

  // the marker stays over the element, also after the page loads again
  await expect(page.locator("pinrail-markers")).toBeAttached();
  await page.reload();
  await expect(page.locator("pinrail-markers")).toBeAttached();

  // the element changes, or goes: Check again shows it now, or says it is gone
  if (captures) {
    await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>("button.save")!;
      button.style.background = "#5b5fc7";
      button.style.color = "white";
    });
    await page.bringToFront();
    const sent = panel.getByRole("region", { name: "Sent picks" });
    await sent.getByRole("button", { name: "Check again" }).click();
    await expect(sent.getByRole("img", { name: "Pick 1 now" })).toBeVisible();
    if (shots) await panel.screenshot({ path: `${shots}/panel-check-again.png` });
  }
  await page.evaluate(() => document.querySelector("button.save")!.remove());
  await page.bringToFront();
  const sent = panel.getByRole("region", { name: "Sent picks" });
  await sent.getByRole("button", { name: "Check again" }).click();
  await expect(sent.getByTestId("sent-pick").first()).toContainText("Not on the page any more");
  if (captures) await expect(sent.getByRole("img", { name: "Pick 1 as sent" })).toBeVisible();
  if (shots) await panel.screenshot({ path: `${shots}/panel-sent-picks.png` });

  // a reply on the pick reaches the agent
  await sent.getByRole("textbox", { name: "Reply on pick 1" }).fill("It is gone now?");
  await sent.getByRole("textbox", { name: "Reply on pick 1" }).press("Enter");
  await expect(sent.getByRole("textbox", { name: "Reply on pick 1" })).toHaveAttribute("placeholder", /Sent/);
  expect(pinrail(["status", "Looking"], { env }).stdout).toContain("About pick 1 (button.save): It is gone now?");
});

test.describe("with the permission to capture tabs", () => {
  test.use({ granted: ["<all_urls>"] });

  test("the screenshot of a message shows its own picks, not the markers of the one before", async ({
    context,
    worker,
    extensionId,
    site,
  }) => {
    const agentSession = `shots-${Date.now()}`;
    const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
    expect(pinrail(["status", "--start", "Check the markers"], { env }).code).toBe(0);
    const panel = await pairedPanel(context, worker, extensionId, SCOPES);
    await panel.getByRole("button", { name: /Check the markers/ }).click();
    const page = await context.newPage();
    await page.goto(`${site.url}/picker.html`);
    await page.bringToFront();
    const box = panel.getByRole("textbox", { name: "Message to the agent" });
    const sendPick = async (selector: string, text: string) => {
      await panel.getByRole("button", { name: "Pick", exact: true }).click();
      await expect(page.locator("pinrail-picker")).toBeAttached();
      await page.locator(selector).click();
      await box.click();
      await box.press("End");
      await box.pressSequentially(text);
      await panel.getByRole("button", { name: "Send the message" }).click();
      await expect(box).toHaveText("");
    };

    await sendPick("button.save", "first");
    await expect(page.locator("pinrail-markers")).toBeAttached();
    await sendPick("input.search", "second");

    const messages = JSON.parse(pinrail(["status", "Looking"], { env }).stdout).messages;
    // a second screenshot in the same second has a number after its time
    const shot = /\/\S+\/feedback-[\d-]+\.png/.exec(messages.at(-1).text)![0];
    const save = (await page.locator("button.save").boundingBox())!;
    // the accent-coloured pixels on the edge of the first pick's element
    const marked = await panel.evaluate(
      async ({ data, rect, pageWidth }) => {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        // the screenshot is the page's viewport, in device pixels
        const scale = image.width / pageWidth;
        const x = Math.floor((rect.x - 4) * scale);
        const y = Math.floor((rect.y - 4) * scale);
        const width = Math.ceil((rect.width + 8) * scale);
        const height = Math.ceil((rect.height + 8) * scale);
        const { data: pixels } = context.getImageData(x, y, width, height);
        let accent = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          // #5965cb, the markers' colour
          if (
            Math.abs(pixels[i] - 0x59) < 24 &&
            Math.abs(pixels[i + 1] - 0x65) < 24 &&
            Math.abs(pixels[i + 2] - 0xcb) < 24
          )
            accent += 1;
        }
        return accent;
      },
      {
        data: fs.readFileSync(shot).toString("base64"),
        rect: save,
        pageWidth: await page.evaluate(() => innerWidth),
      },
    );
    expect(marked).toBe(0);
  });

  test("the Settings menu toggles automatic pick screenshots off and back on", async ({
    context,
    worker,
    extensionId,
    site,
  }) => {
    const agentSession = `shot-toggle-${Date.now()}`;
    const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
    expect(pinrail(["status", "--start", "Toggle pick screenshots"], { env }).code).toBe(0);
    const panel = await pairedPanel(context, worker, extensionId, SCOPES);
    await panel.getByRole("button", { name: /Toggle pick screenshots/ }).click();
    const page = await context.newPage();
    await page.goto(`${site.url}/picker.html`);
    await page.bringToFront();
    const box = panel.getByRole("textbox", { name: "Message to the agent" });

    const sendPick = async (selector: string, note: string) => {
      await panel.getByRole("button", { name: "Pick", exact: true }).click();
      await expect(page.locator("pinrail-picker")).toBeAttached();
      await page.locator(selector).click();
      await box.click();
      await box.press("End");
      await box.pressSequentially(note);
      await panel.getByRole("button", { name: "Send the message" }).click();
      await expect(box).toHaveText("");
    };

    // Open Settings dropdown and turn off "Attach screenshot with picks"
    const settingsBtn = panel.getByRole("button", { name: "Settings" });
    await settingsBtn.click();
    const menu = panel.getByRole("menu", { name: "Settings" });
    const shotToggle = menu.getByRole("menuitemcheckbox", { name: /Attach screenshot with picks/ });
    await expect(shotToggle).toHaveAttribute("aria-checked", "true");
    await shotToggle.click();
    await expect(shotToggle).toHaveAttribute("aria-checked", "false");
    // Escape closes the dropdown cleanly
    await panel.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // Send a pick with screenshots disabled: tag arrives, no screenshot file or warning notice
    await sendPick("button.save", "no shot");
    await expect(panel.getByRole("status").filter({ hasText: "without a screenshot" })).toHaveCount(0);

    const first = JSON.parse(pinrail(["status", "Check without screenshot"], { env }).stdout).messages;
    expect(first).toHaveLength(1);
    expect(first[0].text).toContain("<pinrail-pick ");
    expect(first[0].text).not.toMatch(/feedback-[\d-]+\.png/);

    const { url } = loadState();
    const recordedOff = await (await fetch(`${url}/api/v1/sessions/claude-code/${agentSession}/browser/picks`)).json();
    expect(recordedOff.picks[0]).toMatchObject({ selector: "button.save", screenshot: null, page_screenshot: null });

    // Turn screenshots back on in Settings and send another pick
    await settingsBtn.click();
    await expect(shotToggle).toHaveAttribute("aria-checked", "false");
    await shotToggle.click();
    await expect(shotToggle).toHaveAttribute("aria-checked", "true");
    await panel.keyboard.press("Escape");

    await sendPick("input.search", "with shot");
    const second = JSON.parse(pinrail(["status", "Check with screenshot"], { env }).stdout).messages;
    expect(second).toHaveLength(1);
    expect(second[0].text).toMatch(/\/\S+\/feedback-[\d-]+\.png/);
  });

  test("Cmd/Ctrl+Click, C while picking, and Sent picks copy Markdown context to clipboard", async ({
    context,
    worker,
    extensionId,
    site,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const agentSession = `copy-pick-${Date.now()}`;
    const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
    expect(pinrail(["status", "--start", "Copy pick context"], { env }).code).toBe(0);
    const panel = await pairedPanel(context, worker, extensionId, SCOPES);
    await panel.getByRole("button", { name: /Copy pick context/ }).click();

    const page = await context.newPage();
    await page.goto(`${site.url}/picker.html`);
    await page.bringToFront();

    // Attach React dev metadata to button.save to verify MAIN-world source enrichment on copy
    await page.evaluate(() => {
      function SaveButton() {}
      const btn = document.querySelector("button.save")!;
      Object.assign(btn, {
        __reactFiber$copy: {
          type: "button",
          return: {
            type: SaveButton,
            _debugSource: { fileName: "/src/SaveButton.tsx", lineNumber: 12, columnNumber: 5 },
            return: null,
          },
        },
      });
    });

    const box = panel.getByRole("textbox", { name: "Message to the agent" });

    // 1. Ctrl/Cmd+Click while picking copies enriched Markdown without adding a pill to the composer
    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(page.locator("pinrail-picker")).toBeAttached();
    await page.locator("button.save").click({ modifiers: ["Control"] });
    await expect(page.locator("pinrail-picker")).not.toBeAttached();

    const copiedClick = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedClick).toContain("## `button.save`");
    expect(copiedClick).toContain("- **Component:** `SaveButton` — `/src/SaveButton.tsx:12:5` (react)");
    expect(copiedClick).toContain("- **Styles:**");
    expect(copiedClick).toContain("```html");
    expect(copiedClick).toContain("button");
    await expect(box).toHaveText("");

    // 2. Pressing C while hovering copies the highlighted element without clicking
    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(page.locator("pinrail-picker")).toBeAttached();
    await page.locator("input.search").hover();
    await page.keyboard.press("c");
    await expect(page.locator("pinrail-picker")).not.toBeAttached();

    const copiedKey = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedKey).toContain("## `input.search`");
    expect(copiedKey).toContain("```html");
    await expect(box).toHaveText("");

    // 3. Expanded Sent picks row has a Copy button that copies its Markdown context
    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(page.locator("pinrail-picker")).toBeAttached();
    await page.locator("button.save").click();
    await expect(box.getByLabel("Pick 1: button.save")).toBeVisible();
    await panel.getByRole("button", { name: "Send the message" }).click();
    await expect(box).toHaveText("");

    await panel.bringToFront();
    const sent = panel.getByRole("region", { name: "Sent picks" });
    await sent.getByRole("button", { name: /Sent picks/ }).click();
    await sent.getByRole("button", { name: "Copy pick 1 context" }).click();
    const copiedSent = await panel.evaluate(() => navigator.clipboard.readText());
    expect(copiedSent).toContain("## `button.save`");
    expect(copiedSent).toContain("- **Component:** `SaveButton` — `/src/SaveButton.tsx:12:5` (react)");
  });

  test("recorded prompts render picks as pills, hide the Pinrail note and paths, and never overflow horizontally", async ({
    context,
    worker,
    extensionId,
  }) => {
    const agentSession = `thread-pills-${Date.now()}`;
    const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
    expect(pinrail(["status", "--start", "Check thread pills"], { env }).code).toBe(0);

    const { url } = loadState();
    const prompt = [
      "<pinrail>",
      "Each <pinrail-pick> in this message is an element the person picked in the browser.",
      "</pinrail>",
      "",
      '<pinrail-pick n="1" label="span.label" tab="272102819" url="http://localhost:4870/">div.tile:nth-of-type(7) > span.label</pinrail-pick> Check wrapping on https://example.com/very/long/unbroken/path/that/should/wrap/cleanly/without/horizontal/scrollbars',
      "",
      `/Users/test/.local/share/pinrail/sessions/claude-code/${agentSession}/files/feedback-20261209193854.png`,
    ].join("\n");

    const posted = await fetch(`${url}/api/v1/sessions/claude-code/${agentSession}/reports`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ event: "prompt", at: new Date().toISOString(), detail: { prompt } }),
    });
    expect(posted.ok).toBe(true);

    const panel = await pairedPanel(context, worker, extensionId, SCOPES);
    await panel.setViewportSize({ width: 340, height: 700 });
    await panel.getByRole("button", { name: /Check thread pills/ }).click();

    const thread = panel.getByLabel("Thread");
    await expect(thread.getByLabel("Pick 1: span.label")).toBeVisible();
    await expect(thread).toContainText("Check wrapping on");
    await expect(thread).not.toContainText("<pinrail-pick");
    await expect(thread).not.toContainText("Each <pinrail-pick>");
    await expect(thread).not.toContainText("feedback-20261209193854.png");

    // Thread wraps long unbroken tokens cleanly without introducing horizontal scrollbars
    const overflow = await thread.evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
    expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
  });
});

test("while picking, the arrow keys walk the pick even with the caret in the message box", async ({
  context,
  worker,
  extensionId,
  site,
}) => {
  const agentSession = `walk-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", "Walk the pick"], { env }).code).toBe(0);
  const panel = await pairedPanel(context, worker, extensionId, SCOPES);
  await panel.getByRole("button", { name: /Walk the pick/ }).click();
  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html`);
  await page.bringToFront();
  const box = panel.getByRole("textbox", { name: "Message to the agent" });

  await panel.getByRole("button", { name: "Pick", exact: true }).click();
  await expect(page.locator("pinrail-picker")).toBeAttached();
  // the person goes back to writing while picking
  await box.click();
  await box.pressSequentially("Space");
  const grace = page.locator(".members li").nth(1);
  await grace.hover();
  await panel.keyboard.press("ArrowUp");
  await grace.click();
  await expect(box.getByLabel("Pick 1: ul.members")).toBeVisible();
  // once picking ends, the arrow keys are the box's again
  await expect(box).toContainText("Space");
});

test("after a pick, what the person types in the page goes after its pill in the box", async ({
  context,
  worker,
  extensionId,
  site,
}) => {
  const agentSession = `type-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", "Type after the pick"], { env }).code).toBe(0);
  const panel = await pairedPanel(context, worker, extensionId, SCOPES);
  await panel.getByRole("button", { name: /Type after the pick/ }).click();
  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html`);
  await page.bringToFront();
  const box = panel.getByRole("textbox", { name: "Message to the agent" });

  await panel.getByRole("button", { name: "Pick", exact: true }).click();
  await expect(page.locator("pinrail-picker")).toBeAttached();
  await panel.evaluate(() => (document.hasFocus = () => false));
  await page.locator("button.save").click();
  await expect(box.getByLabel("Pick 1: button.save")).toBeVisible();
  // the click of the pick gave the page the keyboard, and the picker
  // passes what the person types on to the box
  // the side panel without the keyboard, which Playwright gives every page,
  // draws a caret of its own, after the pill
  const caret = panel.locator(".compose-caret");
  await expect(caret).toBeVisible();
  const pill = await box.getByLabel("Pick 1: button.save").boundingBox();
  const before = (await caret.boundingBox())!.x;
  expect(before).toBeGreaterThanOrEqual(pill!.x + pill!.width);
  await page.keyboard.type("is too smal");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("ll");
  // and moves along with the text
  await expect.poll(async () => (await caret.boundingBox())!.x).toBeGreaterThan(before + 40);
  if (shots) await panel.screenshot({ path: `${shots}/panel-typing-after-pick.png` });
  await expect(box).toBeFocused();
  // the text follows the pill
  await expect.poll(() => box.evaluate((el) => el.lastChild?.textContent)).toBe(" is too small");
  // a click in the page gives it its keys back
  const search = page.locator("input.search");
  await search.click();
  await page.keyboard.type("x");
  await expect(search).toHaveValue("x");
  await expect(panel.locator(".compose-caret")).toHaveCount(0);
  await expect.poll(() => box.evaluate((el) => el.lastChild?.textContent)).toBe(" is too small");
});
