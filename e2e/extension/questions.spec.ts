// An agent's question, answered in the side panel by a browser the person
// let answer questions.

import fs from "node:fs";
import path from "node:path";
import { pinrail, startWaiter } from "../helpers/pinrail";
import { scratch } from "../helpers/scratch";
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

  // a long title in the banner shrinks, and its Answer button stays whole
  const banner = panel.getByRole("region", { name: "Waiting for you" });
  await expect(banner.getByRole("button", { name: "Answer", exact: true })).toBeInViewport({ ratio: 1 });

  const card = panel.getByRole("form", { name: /Question/ });
  // the recommendation is marked, not picked: until the person answers,
  // both questions would go back unanswered
  await expect(card.getByRole("radio", { name: /staging/ })).not.toBeChecked();
  await expect(card.getByText("Recommended")).toBeVisible();
  await expect(card.getByRole("button", { name: "Answer, 2 unanswered" })).toBeVisible();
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
  await expect(panel.getByLabel("Thread").getByRole("link", { name: "Open in Pinrail" })).toBeVisible();
  await expect(panel.getByRole("form", { name: /Question/ })).toHaveCount(0);
  asking.proc.kill();
});

test("a review waiting for the person shows in a banner over the session", async ({ context, worker, extensionId }) => {
  const agentSession = `banner-${Date.now()}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: agentSession };
  expect(pinrail(["status", "--start", "Rework the hero"], { env }).code).toBe(0);
  const data = path.join(scratch("pinrail-banner-"), "payload.json");
  fs.writeFileSync(data, JSON.stringify({ groups: [{ title: "Hero", items: [{ id: 1, title: "Smaller figure" }] }] }));
  const review = startWaiter(["submit", "list", "--title", "Hero section changes", "--data", data, "--wait"], env);
  const id = await review.reviewId;
  const asking = startWaiter(["ask", "Keep the old endpoint?", "--yes-no"], env);
  const panel = await pairedPanel(context, worker, extensionId, [...BASE, "questions:answer"]);
  await panel.getByRole("button", { name: /Rework the hero/ }).click();

  const banner = panel.getByRole("region", { name: "Waiting for you" });
  await expect(banner).toContainText("2 reviews wait for you");
  await expect(banner.getByRole("link", { name: "Open in Pinrail" })).toHaveAttribute(
    "href",
    `pinrail://reviews/${id}`,
  );
  // Chrome opens an app's link from a tab, with its prompt, and not from the side panel
  await panel.evaluate(() => {
    const opened: string[] = [];
    (window as any).opened = opened;
    chrome.tabs.update = ((tabId: number, change: { url: string }) => {
      opened.push(change.url);
      return Promise.resolve({ id: tabId });
    }) as any;
  });
  await banner.getByRole("link", { name: "Open in Pinrail" }).click();
  await expect.poll(() => panel.evaluate(() => (window as any).opened)).toEqual([`pinrail://reviews/${id}`]);
  await expect(panel).toHaveURL(/panel\.html/);
  // a question the panel answers is answered in its card
  await banner.getByRole("button", { name: "Answer" }).click();
  const question = panel.getByRole("form", { name: /Keep the old endpoint/ });
  await expect(question).toBeInViewport();
  if (shots) await panel.screenshot({ path: `${shots}/review-banner.png` });

  // the banner lists what still waits, and goes once nothing does
  await question.getByLabel("Yes").check();
  await question.getByRole("button", { name: "Answer" }).click();
  expect((await asking.done).code).toBe(0);
  await expect(banner).toContainText("Waiting for your review");
  expect(pinrail(["withdraw", id, "--reason", "done"], { env }).code).toBe(0);
  await expect(banner).toHaveCount(0);
  review.proc.kill();
});
