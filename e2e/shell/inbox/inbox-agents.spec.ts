// Agents in the inbox: one that waits on the person in its terminal is in
// Waiting on you, and one that finished a turn is an update.

import { expect, test, type APIRequestContext, type Page } from "../fixtures";
import { clearInbox, core, sessionId, settingsSection } from "../helpers";

let n = 0;
const fresh = () => `s-agents-${Date.now()}-${++n}`;

async function post(request: APIRequestContext, session: string, path: string, data: unknown) {
  const response = await request.post(`${core}/api/v1/sessions/claude-code/${session}/${path}`, { data });
  expect(response.status(), await response.text()).toBeLessThan(300);
}

/** A session the agent named, with one turn under way. */
async function started(request: APIRequestContext, session: string, title: string) {
  await post(request, session, "status", { kind: "start", text: title, origin: { repo: "acme/api" } });
  await post(request, session, "reports", { event: "prompt", detail: { prompt: "Go" } });
}

const row = (page: Page, section: string, title: string) =>
  page.getByRole("region", { name: section }).getByTestId("update-row").filter({ hasText: title });

test("an agent waiting in its terminal waits on you, a finished one is an update, E marks it done and Enter opens it", async ({
  page,
}) => {
  await clearInbox(page.request);
  const waiting = fresh();
  const finished = fresh();
  const run = Date.now();
  await started(page.request, waiting, `Agents: deploy ${run}`);
  await post(page.request, waiting, "reports", {
    event: "needs_input",
    wait: "permission",
    detail: { tool: "Bash", summary: "npm run deploy" },
  });
  await started(page.request, finished, `Agents: lint ${run}`);
  await post(page.request, finished, "reports", { event: "turn_ended", end: "done", detail: { reply: "Clean." } });

  await page.goto("/#/");
  const asks = row(page, "Waiting on you", `Agents: deploy ${run}`);
  await expect(asks).toContainText("permission");
  await expect(asks).toContainText("npm run deploy");
  const done = row(page, "Updates", `Agents: lint ${run}`);
  await expect(done).toContainText("finished");

  // E marks the finished row done, which takes it off the list
  await done.hover();
  await page.keyboard.press("e");
  await expect(row(page, "Updates", `Agents: lint ${run}`)).toHaveCount(0);

  // the row lit opens its session with Enter
  await asks.hover();
  await expect(asks).toHaveClass(/is-focused/);
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("thread").getByTestId("presence-chip")).toHaveText("Needs you · Bash permission");
});

test("a session muted with its bell leaves the inbox until it is unmuted", async ({ page }) => {
  await clearInbox(page.request);
  const session = fresh();
  const run = Date.now();
  const title = `Agents: muted ${run}`;
  const other = fresh();
  const finish = () => post(page.request, session, "reports", { event: "turn_ended", end: "done", detail: {} });
  await started(page.request, session, title);
  await finish();
  await page.goto("/#/");
  await expect(row(page, "Updates", title)).toHaveCount(1);

  await row(page, "Updates", title).click();
  const bell = page.getByTestId("thread").getByRole("button", { name: "Mute notifications" });
  await bell.click();
  await expect(page.getByText("Notifications are muted")).toBeVisible();
  const unmute = page.getByTestId("thread").getByRole("button", { name: "Unmute notifications" });
  await expect(unmute).toHaveAttribute("aria-pressed", "true");

  // another finished turn does not bring it back
  await post(page.request, session, "reports", { event: "prompt", detail: { prompt: "Again" } });
  await finish();
  await started(page.request, other, `Agents: not muted ${run}`);
  await post(page.request, other, "reports", { event: "turn_ended", end: "done", detail: {} });
  await page.goto("/#/");
  await expect(row(page, "Updates", `Agents: not muted ${run}`)).toHaveCount(1);
  await expect(row(page, "Updates", title)).toHaveCount(0);

  await page.goto(`/#/sessions/claude-code/${await sessionId(page.request, "claude-code", session)}`);
  await page.getByTestId("thread").getByRole("button", { name: "Unmute notifications" }).click();
  await expect(page.getByText("Notifications are on again")).toBeVisible();
  await post(page.request, session, "reports", { event: "prompt", detail: { prompt: "Once more" } });
  await finish();
  await page.goto("/#/");
  await expect(row(page, "Updates", title)).toHaveCount(1);
});

test("with On return, the read updates are marked done when the person comes back to the inbox", async ({ page }) => {
  await clearInbox(page.request);
  const run = Date.now();
  const read = `Agents: read ${run}`;
  const unread = `Agents: unread ${run}`;
  for (const title of [read, unread]) {
    const session = fresh();
    await started(page.request, session, title);
    await post(page.request, session, "reports", { event: "turn_ended", end: "done", detail: {} });
  }
  try {
    await page.goto("/#/");
    await page.keyboard.press("ControlOrMeta+,");
    await settingsSection(page, "General").click();
    await page
      .getByRole("radiogroup", { name: "Mark read updates as done" })
      .getByRole("radio", { name: "On return" })
      .click();
    await expect(page.getByText("Read updates are marked done when you return to the inbox.")).toBeVisible();
    await page.keyboard.press("Escape");

    // the setting changes nothing on the inbox already open
    await row(page, "Updates", read).click();
    await expect(row(page, "Updates", read)).toHaveClass(/is-read/);
    await page.keyboard.press("Escape");
    await expect(row(page, "Updates", read)).toHaveCount(1);

    await page.goto("/#/sessions");
    await page.goto("/#/");
    await expect(row(page, "Updates", unread)).toHaveCount(1);
    await expect(row(page, "Updates", read)).toHaveCount(0);
  } finally {
    await page.request.patch(`${core}/api/v1/settings`, { data: { inbox: { done_read: "week" } } });
  }
});
