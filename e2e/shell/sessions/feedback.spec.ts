// A feedback report an agent sent with `pinrail feedback`, in its session's
// thread: opened from the inbox, sent or not; and the setting in Settings ›
// Privacy that sends reports without asking or turns them off.

import path from "node:path";
import { expect, test, type APIRequestContext, type Page } from "../fixtures";
import { clearInbox, core, settingSaved, settingsDialog, settingsSection } from "../helpers";

const row = (page: Page, title: string) => page.getByTestId("review-row").filter({ hasText: title });
const report = (page: Page) => page.getByTestId("feedback-report");

let n = 0;
const fresh = () => `s-feedback-${Date.now()}-${++n}`;

async function sendReport(request: APIRequestContext, session: string, subject: string) {
  const response = await request.post(`${core}/api/v1/feedback`, {
    data: {
      requested_by: "claude-code",
      session,
      payload: {
        subject,
        message: "Run from a subfolder, `pinrail ask --context @notes.md` said the file does not exist.",
        kind: "problem",
        cli_version: "0.9.0",
      },
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { review: { id: string } }).review.id;
}

test("a report opens in its session's thread, where the person sends it or not", async ({ page }) => {
  await clearInbox(page.request);
  const id = await sendReport(page.request, fresh(), "pinrail ask --context fails in a subfolder");
  await page.goto("/#/");
  await expect(row(page, "pinrail ask --context fails in a subfolder")).toContainText(
    "claude-code has feedback for the Pinrail team",
  );
  await row(page, "pinrail ask --context fails in a subfolder").click();
  await expect(report(page).getByRole("textbox", { name: "Subject" })).toHaveValue(
    "pinrail ask --context fails in a subfolder",
  );
  if (process.env.PINRAIL_SHOTS)
    await report(page).screenshot({ path: path.join(process.env.PINRAIL_SHOTS, "feedback-report.png") });

  // the service cannot be reached: the report stays, with the reason
  await report(page)
    .getByRole("button", { name: /Send to the Pinrail team/ })
    .click();
  await expect(report(page)).toContainText("could not reach the feedback service");

  await report(page).getByRole("button", { name: "Don't send" }).click();
  await expect(report(page)).toContainText("Not sent");
  const review = await (await page.request.get(`${core}/api/v1/reviews/${id}`)).json();
  expect(review.status).toBe("discarded");
  if (process.env.PINRAIL_SHOTS)
    await report(page).screenshot({ path: path.join(process.env.PINRAIL_SHOTS, "feedback-report-not-sent.png") });
});

test("Settings › Privacy turns agents' reports off, and a report is then refused", async ({ page, request }) => {
  await page.goto("/#/");
  await page.keyboard.press("ControlOrMeta+,");
  await settingsSection(page, "Privacy").click();
  const choice = (name: string) =>
    settingsDialog(page).getByRole("radiogroup", { name: "Feedback from agents" }).getByRole("radio", { name });
  await expect(choice("Ask me")).toBeChecked();
  if (process.env.PINRAIL_SHOTS)
    await settingsDialog(page).screenshot({ path: path.join(process.env.PINRAIL_SHOTS, "feedback-setting.png") });
  await choice("Off").click();
  await settingSaved(request, (s) => s.feedback.from_agents, "off");
  const response = await request.post(`${core}/api/v1/feedback`, {
    data: { requested_by: "claude-code", payload: { subject: "A subject", message: "A message", kind: "idea" } },
  });
  expect(await response.json()).toEqual({ status: "off" });
  await choice("Ask me").click();
  await settingSaved(request, (s) => s.feedback.from_agents, "ask");
});
