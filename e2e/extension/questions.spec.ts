// An agent's question, answered in the side panel by a browser the person
// let answer questions.

import { pinrail, startWaiter } from "../helpers/pinrail";
import { expect, test } from "./fixtures";
import { pairedPanel } from "./pairing";

const shots = process.env.PANEL_SHOTS;
const BASE = ["sessions:read", "sessions:message", "sessions:files", "browser:link"];

test("an agent's question is answered in the side panel", async ({ context, worker, extensionId }) => {
  const agentSession = `ask-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", "Deploy the docs site"], { env }).code).toBe(0);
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
  const panel = await pairedPanel(context, worker, extensionId, [...BASE, "questions:answer"]);
  await panel.getByRole("button", { name: /Deploy the docs site/ }).click();

  const card = panel.getByRole("form", { name: /Question/ });
  await expect(card.getByRole("radio", { name: /staging/ })).toBeChecked();
  if (shots) await panel.screenshot({ path: `${shots}/panel-question.png` });
  await card.getByRole("radio", { name: "production" }).check();
  await card.getByRole("radio", { name: "Yes" }).check();
  await card.getByRole("button", { name: "Answer" }).click();
  await expect(card).toHaveCount(0);

  const answered = await asking.done;
  expect(answered.code).toBe(0);
  expect(answered.stdout).toContain("production");
  expect(answered.stdout.toLowerCase()).toContain("yes");
});

test("without the grant, a question opens in the app", async ({ context, worker, extensionId }) => {
  const agentSession = `ask-plain-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", "Rename the CLI flag"], { env }).code).toBe(0);
  const asking = startWaiter(["ask", "Call it --watch?", "--yes-no"], env);
  const panel = await pairedPanel(context, worker, extensionId, BASE);
  await panel.getByRole("button", { name: /Rename the CLI flag/ }).click();
  await expect(panel.getByRole("link", { name: "Open in Pinrail" })).toBeVisible();
  await expect(panel.getByRole("form", { name: /Question/ })).toHaveCount(0);
  asking.proc.kill();
});
