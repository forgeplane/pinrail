// Picks go to the agent in the person's message, as pills in the text that
// reach the agent as tags, and in full for `pinrail browser picks`.

import fs from "node:fs";
import { pinrail } from "../helpers/pinrail";
import { loadState } from "../helpers/state";
import { expect, test } from "./fixtures";
import { pairedPanel } from "./pairing";

// the path of a pick's screenshot, as the agent reads it: a Windows one
// has a drive and backslashes
const SHOT = /(?:[A-Za-z]:)?[\\/]\S+[\\/]feedback-[\d-]+\.png/;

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
  /** Picks the element in the page, which puts its pill at the caret. The
   *  pill can come a moment after the click, while the screenshot is taken,
   *  and goes where the caret is then: so the next words wait for it. */
  let picked = 0;
  const pick = async (selector: string) => {
    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(page.locator("pinrail-picker")).toBeAttached();
    await page.locator(selector).click();
    // picking goes on after a pick, until Escape
    await page.keyboard.press("Escape");
    await expect(page.locator("pinrail-picker")).not.toBeAttached();
    picked += 1;
    await expect(box.getByLabel(new RegExp(`^Pick ${picked}:`))).toBeVisible();
  };
  /** Puts the caret at the end of the message, which may wrap: End alone ends the line clicked. */
  const toEnd = async () => {
    const { width, height } = (await box.boundingBox())!;
    await box.click({ position: { x: width - 4, y: height - 4 } });
    await box.press("End");
  };
  /** Types at the end of the message. */
  const type = async (text: string) => {
    await toEnd();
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
  await toEnd();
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
  const message = panel.getByTestId("waiting-message");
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

  // a pill in the thread opens its pick in the Picks tab
  await panel.getByRole("tab", { name: "Thread" }).click();
  await panel
    .getByRole("button", { name: /^Pick 1: button\.save, .*Open in Picks$/ })
    .first()
    .click();
  await expect(panel.getByRole("tab", { name: "Picks" })).toHaveAttribute("aria-selected", "true");
  const sent = panel.getByRole("region", { name: "Sent picks" });
  const row = sent.getByTestId("sent-pick").first();
  await expect(row).toHaveClass(/is-highlighted/);

  // Show on page scrolls to the element and flashes it
  await page.evaluate(() => {
    document.body.style.minHeight = "4000px";
    scrollTo(0, 3000);
  });
  await page.bringToFront();
  await row.getByRole("button", { name: "Show pick 1 on the page" }).click();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeLessThan(3000);

  // the element changes, or goes: Check again shows it now, and says which
  if (captures) {
    await page.evaluate(() => {
      const button = document.querySelector<HTMLElement>("button.save")!;
      button.style.background = "#5b5fc7";
      button.style.color = "white";
    });
    await page.bringToFront();
    await sent.getByRole("button", { name: "Check again" }).click();
    await expect(sent.getByRole("img", { name: "Pick 1 now" })).toBeVisible();
    await expect(row).toContainText("Changed");
    if (shots) await panel.screenshot({ path: `${shots}/panel-check-again.png` });
  }
  await page.evaluate(() => document.querySelector("button.save")!.remove());
  await page.bringToFront();
  await sent.getByRole("button", { name: "Check again" }).click();
  await expect(row).toContainText("Gone");
  if (captures) await expect(sent.getByRole("img", { name: "Pick 1 as sent" })).toBeVisible();
  if (shots) await panel.screenshot({ path: `${shots}/panel-sent-picks.png` });

  // a newer message's pick numbers on from the session's picks, also when
  // the extension numbered it for another session, from 1
  await worker.evaluate(() => chrome.storage.session.set({ pickNumberFrom: 1 }));
  await page.bringToFront();
  await panel.getByRole("button", { name: "Pick", exact: true }).click();
  await expect(page.locator("pinrail-picker")).toBeAttached();
  await page.locator("button.cancel").click();
  await page.keyboard.press("Escape");
  await expect(box.getByLabel(/^Pick 3:/)).toBeVisible();
  await box.pressSequentially("can go too");
  await box.press("Enter");
  await expect(box).toHaveText("");

  // Reply puts the older pick's pill in the message box, and the agent
  // reads that pick by its number
  await panel.getByRole("tab", { name: "Picks" }).click();
  const older = sent.getByTestId("sent-pick").filter({ hasText: "button.save" });
  await older.getByRole("button", { name: "Reply about pick 1" }).click();
  await expect(box.getByLabel(/^Pick 1: .*save/)).toBeVisible();
  await box.pressSequentially("is it gone now?");
  await box.press("Enter");
  await expect(box).toHaveText("");
  // its pill opens the pick, which is gone
  await expect(
    panel.getByTestId("waiting-message").getByRole("button", { name: /^Pick 1: .*, gone\. Open in Picks$/ }),
  ).toBeVisible();
  let heard = "";
  await expect
    .poll(() => (heard += pinrail(["status", "Looking"], { env }).stdout.replace(/\\"/g, '"')))
    .toMatch(/<pinrail-pick n="1" label="[^"]*"[^>]*>[^<]*button\.save<\/pinrail-pick> is it gone now\?/);
  expect(heard).toContain('<pinrail-pick n="3"');
  expect(pinrail(["browser", "picks", "1"], { env }).stdout).toContain("button.save");
  expect(pinrail(["browser", "picks", "3"], { env }).stdout).toContain("button.cancel");

  // Clear markers in the top bar removes the page's markers, and then hides
  await page.bringToFront();
  await panel.getByRole("button", { name: "Clear markers" }).click();
  await expect(page.locator("pinrail-markers")).not.toBeAttached();
  await expect(panel.getByRole("button", { name: "Clear markers" })).toBeHidden();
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
      await page.keyboard.press("Escape");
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
    const shot = SHOT.exec(messages.at(-1).text)![0];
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
      await page.keyboard.press("Escape");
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
    expect(second[0].text).toMatch(SHOT);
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
    // the clipboard is the computer's, and may hold an earlier run's copy
    await page.evaluate(() => navigator.clipboard.writeText(""));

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
    await page.keyboard.press("Escape");
    await expect(page.locator("pinrail-picker")).not.toBeAttached();

    // the copy goes on after Escape, and lands a moment later
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("## `button.save`");
    const copiedClick = await page.evaluate(() => navigator.clipboard.readText());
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
    await page.keyboard.press("Escape");
    await expect(page.locator("pinrail-picker")).not.toBeAttached();

    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("## `input.search`");
    const copiedKey = await page.evaluate(() => navigator.clipboard.readText());
    expect(copiedKey).toContain("```html");
    await expect(box).toHaveText("");

    // 3. A pick in the Picks tab has a Copy button that copies its Markdown context
    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(page.locator("pinrail-picker")).toBeAttached();
    await page.locator("button.save").click();
    await page.keyboard.press("Escape");
    await expect(box.getByLabel("Pick 1: button.save")).toBeVisible();
    await panel.getByRole("button", { name: "Send the message" }).click();
    await expect(box).toHaveText("");

    await panel.bringToFront();
    await panel.getByRole("tab", { name: "Picks" }).click();
    const sent = panel.getByRole("region", { name: "Sent picks" });
    await sent.getByRole("button", { name: "Copy pick 1 context" }).click();
    await expect.poll(() => panel.evaluate(() => navigator.clipboard.readText())).toContain("## `button.save`");
    const copiedSent = await panel.evaluate(() => navigator.clipboard.readText());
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

  test("Check again marks a sent pick whose element looks different as changed", async ({
    context,
    worker,
    extensionId,
    site,
  }) => {
    const agentSession = `check-changed-${Date.now()}`;
    const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
    expect(pinrail(["status", "--start", "Check changed picks"], { env }).code).toBe(0);
    const panel = await pairedPanel(context, worker, extensionId, SCOPES);
    await panel.getByRole("button", { name: /Check changed picks/ }).click();

    const page = await context.newPage();
    await page.goto(`${site.url}/picker.html`);
    await page.evaluate(() => {
      document.body.innerHTML = `
        <div id="first" style="position:absolute;left:40px;top:40px;width:240px;height:80px;background:#dc2626;"></div>
        <div id="second" style="position:absolute;left:40px;top:200px;width:240px;height:80px;background:#16a34a;"></div>
      `;
    });
    await page.bringToFront();
    const box = panel.getByRole("textbox", { name: "Message to the agent" });
    for (const [n, selector] of [
      [1, "#first"],
      [2, "#second"],
    ] as const) {
      await panel.getByRole("button", { name: "Pick", exact: true }).click();
      await expect(page.locator("pinrail-picker")).toBeAttached();
      await page.locator(selector).click();
      await page.keyboard.press("Escape");
      await expect(box.getByLabel(new RegExp(`Pick ${n}:`))).toBeVisible();
    }
    await panel.getByRole("button", { name: "Send the message" }).click();
    await expect(box).toHaveText("");

    await page.evaluate(() => {
      document.querySelector<HTMLElement>("#first")!.style.background = "#2563eb";
    });
    await page.bringToFront();
    await panel.getByRole("tab", { name: "Picks" }).click();
    const sent = panel.getByRole("region", { name: "Sent picks" });
    await expect(sent.getByRole("button", { name: "Check again" })).toBeEnabled();
    await sent.getByRole("button", { name: "Check again" }).click();
    await expect(sent.getByRole("button", { name: "Check again" })).toBeEnabled();
    await expect(sent.getByTestId("sent-pick").nth(0)).toContainText("Changed");
    await expect(sent.getByTestId("sent-pick").nth(1)).toContainText("Same");

    // the pills in the thread say so too
    await panel.getByRole("tab", { name: "Thread" }).click();
    await expect(panel.getByRole("button", { name: /^Pick 1: .*, changed\. Open in Picks$/ }).first()).toBeVisible();
    await expect(panel.getByRole("button", { name: /^Pick 2: .*, same\. Open in Picks$/ }).first()).toBeVisible();
    if (shots) {
      await panel
        .getByRole("button", { name: /^Pick 1: .*, changed\. Open in Picks$/ })
        .first()
        .hover();
      await expect(panel.getByRole("tooltip")).toContainText("Changed");
      await panel.screenshot({ path: `${shots}/panel-pill-tooltip.png` });
    }
  });

  test("per-pick crops match the element as picked even after scrolling away before sending", async ({
    context,
    worker,
    extensionId,
    site,
  }) => {
    const agentSession = `scroll-crops-${Date.now()}`;
    const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
    expect(pinrail(["status", "--start", "Check scrolled pick crops"], { env }).code).toBe(0);
    const panel = await pairedPanel(context, worker, extensionId, SCOPES);
    await panel.getByRole("button", { name: /Check scrolled pick crops/ }).click();

    const page = await context.newPage();
    await page.goto(`${site.url}/picker.html`);
    // Build three distinctly coloured sections far apart vertically so scrolling hides earlier picks
    await page.evaluate(() => {
      document.body.innerHTML = `
        <div id="top-red" style="position:absolute;left:40px;top:40px;width:240px;height:100px;background:#dc2626;"></div>
        <div id="mid-green" style="position:absolute;left:40px;top:1400px;width:240px;height:100px;background:#16a34a;"></div>
        <div id="bot-blue" style="position:absolute;left:40px;top:2800px;width:240px;height:100px;background:#2563eb;"></div>
        <div style="height:4000px;"></div>
      `;
    });
    await page.bringToFront();

    const box = panel.getByRole("textbox", { name: "Message to the agent" });
    const pick = async (selector: string) => {
      await panel.getByRole("button", { name: "Pick", exact: true }).click();
      await expect(page.locator("pinrail-picker")).toBeAttached();
      await page.locator(selector).click();
      await page.keyboard.press("Escape");
      await expect(page.locator("pinrail-picker")).not.toBeAttached();
    };

    // Pick red near top
    await page.evaluate(() => window.scrollTo(0, 0));
    await pick("#top-red");
    await expect(box.getByLabel(/Pick 1:/)).toBeVisible();

    // Scroll to green in the middle and pick it
    await page.evaluate(() => window.scrollTo(0, 1340));
    await pick("#mid-green");
    await expect(box.getByLabel(/Pick 2:/)).toBeVisible();

    // Scroll far down to blue distractor so both picks are off screen, then send
    await page.evaluate(() => window.scrollTo(0, 2740));
    await panel.getByRole("button", { name: "Send the message" }).click();
    await expect(box).toHaveText("");

    const { url } = loadState();
    const recorded = await (await fetch(`${url}/api/v1/sessions/claude-code/${agentSession}/browser/picks`)).json();
    expect(recorded.picks).toHaveLength(2);
    const crop1Path: string = recorded.picks[0].screenshot;
    const crop2Path: string = recorded.picks[1].screenshot;
    const pageShotPath: string = recorded.picks[1].page_screenshot;
    expect(crop1Path).toBeTruthy();
    expect(crop2Path).toBeTruthy();
    expect(pageShotPath).toBeTruthy();

    const dominant = async (filePath: string) =>
      panel.evaluate(async (b64) => {
        const img = new Image();
        img.src = `data:image/png;base64,${b64}`;
        await img.decode();
        const canvas = new OffscreenCanvas(img.width, img.height);
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        const { data } = ctx.getImageData(0, 0, img.width, img.height);
        let red = 0;
        let green = 0;
        let blue = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i];
          const g = data[i + 1];
          const b = data[i + 2];
          if (r > 180 && g < 80 && b < 80) red += 1;
          else if (g > 130 && r < 80 && b < 110) green += 1;
          else if (b > 180 && r < 80 && g < 130) blue += 1;
        }
        return { red, green, blue };
      }, fs.readFileSync(filePath).toString("base64"));

    // Pick 1's Sent crop must show red, Pick 2's must show green, and the fallback overview shows green (not the off-screen blue)
    const c1 = await dominant(crop1Path);
    const c2 = await dominant(crop2Path);
    const overview = await dominant(pageShotPath);
    expect(c1.red).toBeGreaterThan(5000);
    expect(c1.green).toBe(0);
    expect(c1.blue).toBe(0);
    expect(c2.green).toBeGreaterThan(5000);
    expect(c2.red).toBe(0);
    expect(c2.blue).toBe(0);
    expect(overview.green).toBeGreaterThan(5000);
    expect(overview.blue).toBe(0);

    // the Picks tab shows both crops
    await panel.getByRole("tab", { name: "Picks" }).click();
    const sent = panel.getByRole("region", { name: "Sent picks" });
    await expect(sent.getByRole("img", { name: "Pick 1 as sent" })).toBeVisible();
    await expect(sent.getByRole("img", { name: "Pick 2 as sent" })).toBeVisible();

    // Off-screen markers must not clamp a stray purple badge to the top edge of the viewport
    await expect(page.locator("pinrail-markers")).toBeAttached();
    const pageShot = await page.screenshot();
    const strayBadges = await panel.evaluate(async (b64) => {
      const img = new Image();
      img.src = `data:image/png;base64,${b64}`;
      await img.decode();
      const canvas = new OffscreenCanvas(img.width, img.height);
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, Math.min(200, img.width), Math.min(80, img.height));
      let accent = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (Math.abs(data[i] - 0x59) < 24 && Math.abs(data[i + 1] - 0x65) < 24 && Math.abs(data[i + 2] - 0xcb) < 24) {
          accent += 1;
        }
      }
      return accent;
    }, pageShot.toString("base64"));
    expect(strayBadges).toBe(0);
  });

  test("picks from two tabs keep their own crops, send-time outlines, markers, and CLI grouping", async ({
    context,
    worker,
    extensionId,
    site,
  }) => {
    const agentSession = `multi-tab-${Date.now()}`;
    const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
    expect(pinrail(["status", "--start", "Compare two pages"], { env }).code).toBe(0);
    const panel = await pairedPanel(context, worker, extensionId, SCOPES);
    await panel.getByRole("button", { name: /Compare two pages/ }).click();

    const pageA = await context.newPage();
    await pageA.goto(`${site.url}/picker.html`);
    await pageA.evaluate(() => {
      document.title = "Page Alpha";
      document.body.innerHTML = `<div id="alpha-box" style="position:absolute;left:30px;top:30px;width:220px;height:90px;background:#dc2626;">Alpha</div>`;
    });

    const pageB = await context.newPage();
    await pageB.goto(`${site.other}/picker.html`);
    await pageB.evaluate(() => {
      document.title = "Page Beta";
      document.body.innerHTML = `<div id="beta-box" style="position:absolute;left:30px;top:240px;width:220px;height:90px;background:#16a34a;">Beta</div>`;
    });

    const box = panel.getByRole("textbox", { name: "Message to the agent" });

    // Pick on Tab A
    await pageA.bringToFront();
    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(pageA.locator("pinrail-picker")).toBeAttached();
    await pageA.locator("#alpha-box").click();
    await pageA.keyboard.press("Escape");
    await expect(pageA.locator("pinrail-picker")).not.toBeAttached();
    await expect(box.getByLabel(/Pick 1:/)).toBeVisible();

    // Switch to Tab B and pick there
    await pageB.bringToFront();
    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(pageB.locator("pinrail-picker")).toBeAttached();
    await pageB.locator("#beta-box").click();
    await pageB.keyboard.press("Escape");
    await expect(pageB.locator("pinrail-picker")).not.toBeAttached();
    await expect(box.getByLabel(/Pick 2:/)).toBeVisible();

    // Send while Tab B is active
    await pageB.bringToFront();
    await panel.getByRole("button", { name: "Send the message" }).click();
    await expect(box).toHaveText("");

    const { url } = loadState();
    const recorded = await (await fetch(`${url}/api/v1/sessions/claude-code/${agentSession}/browser/picks`)).json();
    expect(recorded.picks).toHaveLength(2);
    expect(recorded.picks[0].page.url).toContain(site.url);
    expect(recorded.picks[1].page.url).toContain(site.other);

    // Check pixel colours of crops and check that feedback screenshot on Tab B does NOT outline Tab A's region (top=30)
    const pixelStats = async (
      filePath: string,
      region?: { x: number; y: number; w: number; h: number; pageWidth: number },
    ) =>
      panel.evaluate(
        async ({ b64, region }) => {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const canvas = new OffscreenCanvas(img.width, img.height);
          const ctx = canvas.getContext("2d")!;
          ctx.drawImage(img, 0, 0);
          let sx = 0;
          let sy = 0;
          let sw = img.width;
          let sh = img.height;
          if (region) {
            const scale = img.width / region.pageWidth;
            sx = Math.max(0, Math.floor((region.x - 4) * scale));
            sy = Math.max(0, Math.floor((region.y - 4) * scale));
            sw = Math.min(img.width - sx, Math.ceil((region.w + 8) * scale));
            sh = Math.min(img.height - sy, Math.ceil((region.h + 8) * scale));
          }
          const { data } = ctx.getImageData(sx, sy, sw, sh);
          let red = 0;
          let green = 0;
          let accent = 0;
          for (let i = 0; i < data.length; i += 4) {
            const r = data[i];
            const g = data[i + 1];
            const b = data[i + 2];
            if (r > 180 && g < 80 && b < 80) red += 1;
            if (g > 130 && r < 80 && b < 110) green += 1;
            if (Math.abs(r - 0x59) < 24 && Math.abs(g - 0x65) < 24 && Math.abs(b - 0xcb) < 24) accent += 1;
          }
          return { red, green, accent };
        },
        { b64: fs.readFileSync(filePath).toString("base64"), region },
      );

    const cropA = await pixelStats(recorded.picks[0].screenshot);
    const cropB = await pixelStats(recorded.picks[1].screenshot);
    expect(cropA.red).toBeGreaterThan(5000);
    expect(cropA.green).toBe(0);
    expect(cropB.green).toBeGreaterThan(5000);
    expect(cropB.red).toBe(0);

    // Tab B's feedback screenshot outlines #beta-box (top=240) and NOT #alpha-box's position (top=30)
    const pageWidth = await pageB.evaluate(() => innerWidth);
    const atAlphaSpot = await pixelStats(recorded.picks[1].page_screenshot, { x: 30, y: 30, w: 220, h: 90, pageWidth });
    const atBetaSpot = await pixelStats(recorded.picks[1].page_screenshot, { x: 30, y: 240, w: 220, h: 90, pageWidth });
    expect(atAlphaSpot.accent).toBe(0);
    expect(atBetaSpot.accent).toBeGreaterThan(100);

    // the Picks tab lists the picks of the page beside the panel, and folds those of the other page
    await pageB.bringToFront();
    await panel.getByRole("tab", { name: "Picks" }).click();
    const sentPicks = panel.getByRole("region", { name: "Sent picks" });
    const thisPage = sentPicks.getByLabel("This page");
    await expect(thisPage.getByTestId("sent-pick")).toHaveCount(1);
    await expect(thisPage.getByTestId("sent-pick")).toContainText("#beta-box");
    const other = sentPicks.getByLabel("Picks on Page Alpha");
    await expect(other).not.toHaveAttribute("open");
    await expect(other.getByTestId("sent-pick")).toContainText("#alpha-box");
    if (shots) await panel.screenshot({ path: `${shots}/panel-picks-pages.png` });
    await other.getByRole("button", { name: "Open page" }).click();
    await expect(thisPage.getByTestId("sent-pick")).toContainText("#alpha-box");
    await expect(sentPicks.getByLabel("Picks on Page Beta").getByTestId("sent-pick")).toContainText("#beta-box");

    // markers show on both tabs, and Clear markers removes those of the tab beside the panel
    await expect(pageA.locator("pinrail-markers")).toBeAttached();
    await expect(pageB.locator("pinrail-markers")).toBeAttached();
    await pageB.bringToFront();
    await panel.getByRole("button", { name: "Clear markers" }).click();
    await expect(pageB.locator("pinrail-markers")).not.toBeAttached();
    await expect(pageA.locator("pinrail-markers")).toBeAttached();
    await pageA.bringToFront();
    await panel.getByRole("button", { name: "Clear markers" }).click();
    await expect(pageA.locator("pinrail-markers")).not.toBeAttached();

    // CLI groups picks across the two pages
    const cliOut = pinrail(["browser", "picks", "--markdown"], { env });
    expect(cliOut.code).toBe(0);
    expect(cliOut.stdout).toContain("2 picks across 2 pages:");
    expect(cliOut.stdout).toContain("On Page Alpha");
    expect(cliOut.stdout).toContain("On Page Beta");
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
  await page.keyboard.press("Escape");
  await expect(box.getByLabel("Pick 1: ul.members")).toBeVisible();
  // once picking ends, the arrow keys are the box's again
  await expect(box).toContainText("Space");
});

test("after a message typed in the page is sent, the box draws its caret at its start", async ({
  context,
  worker,
  extensionId,
  site,
}) => {
  const agentSession = `type-send-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", "Send what was typed"], { env }).code).toBe(0);
  const panel = await pairedPanel(context, worker, extensionId, SCOPES);
  await panel.getByRole("button", { name: /Send what was typed/ }).click();
  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html`);
  await page.bringToFront();
  const box = panel.getByRole("textbox", { name: "Message to the agent" });

  await panel.getByRole("button", { name: "Pick", exact: true }).click();
  await expect(page.locator("pinrail-picker")).toBeAttached();
  await panel.evaluate(() => (document.hasFocus = () => false));
  await page.locator("button.save").click();
  await page.keyboard.press("Escape");
  await expect(box.getByLabel("Pick 1: button.save")).toBeVisible();
  // long enough to wrap, which moves the buttons to a row of their own
  await page.keyboard.type("is too small and its label is cut off on narrow screens, see the footer too");
  const caret = panel.locator(".compose-caret");
  await expect(caret).toBeVisible();
  // the box grew to two lines, and the caret is drawn on the second, after the text
  const inField = async () => {
    const field = (await box.boundingBox())!;
    const drawn = (await caret.boundingBox())!;
    return drawn.y >= field.y && drawn.y + drawn.height <= field.y + field.height;
  };
  await expect(box).toContainText("see the footer too");
  // checked once: a later redraw would hide a caret left where the box was
  await panel.waitForTimeout(300);
  expect(await inField()).toBe(true);

  await page.keyboard.press("Enter");
  await expect(box.getByLabel("Pick 1: button.save")).toHaveCount(0);
  await expect(box).toHaveText("");
  // the caret is drawn on the empty box's first line, at its start
  const at = async () => {
    const field = (await box.boundingBox())!;
    const drawn = (await caret.boundingBox())!;
    return { x: Math.round(drawn.x - field.x), y: Math.round(drawn.y - field.y) };
  };
  await panel.waitForTimeout(300);
  expect(await at()).toEqual({ x: 6, y: 4 });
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
  await page.keyboard.press("Escape");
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

test("after a pick, Backspace in the page removes its pill from the box", async ({
  context,
  worker,
  extensionId,
  site,
}) => {
  const agentSession = `backspace-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", "Backspace after the pick"], { env }).code).toBe(0);
  const panel = await pairedPanel(context, worker, extensionId, SCOPES);
  await panel.getByRole("button", { name: /Backspace after the pick/ }).click();
  const page = await context.newPage();
  await page.goto(`${site.url}/picker.html`);
  await page.bringToFront();
  const box = panel.getByRole("textbox", { name: "Message to the agent" });

  await panel.getByRole("button", { name: "Pick", exact: true }).click();
  await expect(page.locator("pinrail-picker")).toBeAttached();
  await panel.evaluate(() => (document.hasFocus = () => false));
  await page.locator("button.save").click();
  await expect(box.getByLabel("Pick 1: button.save")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("pinrail-picker")).not.toBeAttached();
  await expect(panel.locator(".compose-caret")).toBeVisible();
  await page.keyboard.press("Backspace");
  await expect(box.getByLabel("Pick 1: button.save")).toHaveCount(0);
  // and its pick leaves the picks to send
  await expect
    .poll(() => worker.evaluate(async () => ((await chrome.storage.session.get("batch")).batch ?? []).length))
    .toBe(0);
});

test("Backspace removes a recording's pill that starts the message", async ({ context, worker, extensionId, site }) => {
  const agentSession = `recording-first-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", "Recording first"], { env }).code).toBe(0);
  const panel = await pairedPanel(context, worker, extensionId, SCOPES);
  await panel.getByRole("button", { name: /Recording first/ }).click();
  const box = panel.getByRole("textbox", { name: "Message to the agent" });
  await worker.evaluate(
    (url) =>
      chrome.storage.session.set({
        recorded: [
          {
            id: "first",
            tabId: 1,
            page: { url, title: "Settings" },
            startedAt: Date.now() - 4000,
            endedAt: Date.now(),
            steps: 2,
          },
        ],
      }),
    `${site.url}/picker.html`,
  );
  const pill = box.getByLabel(/^Recording: 2 steps/);
  await expect(pill).toBeVisible();
  await box.click();
  await box.press("End");
  await box.press("Backspace");
  await expect(pill).toHaveCount(0);
  await expect
    .poll(() => worker.evaluate(async () => ((await chrome.storage.session.get("recorded")).recorded ?? []).length))
    .toBe(0);
});
