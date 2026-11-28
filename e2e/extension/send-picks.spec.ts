// Picks go to the agent with the person's message: a message that names
// each pick, and the picks in full for `pinrail browser picks`.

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
  await panel.getByRole("button", { name: "Pick" }).click();
  await expect(page.locator("pinrail-picker")).toBeAttached();
  await page.locator("button.save").click();
  await page.keyboard.press("Escape");

  const picks = panel.getByRole("list", { name: "Picks" });
  await expect(picks.getByTestId("pick-selector")).toHaveText(["button.save"]);
  await panel.getByRole("textbox", { name: "Comment on pick 1" }).fill("Make it the primary style");
  await panel.getByRole("textbox", { name: "Message to the agent" }).fill("Two fixes on this page.");
  if (shots) await panel.screenshot({ path: `${shots}/panel-picks.png` });
  await panel.getByRole("button", { name: "Send" }).click();

  await expect(picks).toHaveCount(0);
  // Chrome captures a tab only with the person's permission, which a test
  // cannot give; EXTENSION_CAPTURES runs a build that holds it
  const captures = !!process.env.EXTENSION_CAPTURES;
  if (!captures) await expect(panel.getByRole("status").filter({ hasText: "without a screenshot" })).toBeVisible();
  await expect(panel.getByTestId("sent-message")).toContainText("1. button.save");

  const delivered = pinrail(["status", "Reading the feedback"], { env });
  expect(delivered.stdout).toContain("Two fixes on this page.");
  expect(delivered.stdout).toContain("Make it the primary style");
  expect(delivered.stdout).toContain("pinrail browser picks");
  const shot = /\/[^\s"\\]+\/feedback-\d+\.png/.exec(delivered.stdout)?.[0];
  expect(!!shot).toBe(captures);
  if (shot && shots) fs.copyFileSync(shot, `${shots}/feedback-annotated.png`);

  const { url } = loadState();
  const recorded = await (await fetch(`${url}/api/v1/sessions/claude-code/${agentSession}/browser/picks`)).json();
  expect(recorded.picks).toHaveLength(1);
  expect(recorded.picks[0]).toMatchObject({ number: 1, selector: "button.save", comment: "Make it the primary style" });
});
