// Settings › Notifications: the kinds of update the inbox shows, and the
// repositories muted, which add only what waits for the person.

import { expect, test, type APIRequestContext, type Page } from "../fixtures";
import { clearInbox, core, createReview, settingsSection } from "../helpers";

let n = 0;
const fresh = () => `s-notify-${Date.now()}-${++n}`;

/** A session in `repo` whose agent finished a turn. */
async function finished(request: APIRequestContext, title: string, repo: string) {
  const session = fresh();
  for (const [path, data] of [
    ["status", { kind: "start", text: title, origin: { repo } }],
    ["reports", { event: "prompt", detail: { prompt: "Go" } }],
    ["reports", { event: "turn_ended", end: "done", detail: {} }],
  ] as const) {
    const response = await request.post(`${core}/api/v1/sessions/claude-code/${session}/${path}`, { data });
    expect(response.status(), await response.text()).toBeLessThan(300);
  }
}

const update = (page: Page, title: string) => page.getByTestId("update-row").filter({ hasText: title });
const waiting = (page: Page, title: string) => page.getByTestId("review-row").filter({ hasText: title });

/** Clicks `target` and waits until the setting it changes is saved. */
async function saving(page: Page, target: ReturnType<Page["getByRole"]>) {
  const saved = page.waitForResponse((r) => r.request().method() === "PATCH" && r.url() === `${core}/api/v1/settings`);
  await target.click();
  expect((await saved).ok()).toBe(true);
}

async function openSettings(page: Page) {
  await page.goto("/#/");
  await page.keyboard.press("ControlOrMeta+,");
  await settingsSection(page, "Notifications").click();
}

test("turning off Agent finished in the inbox keeps finished turns out of it", async ({ page }) => {
  await clearInbox(page.request);
  const run = Date.now();
  try {
    await openSettings(page);
    await saving(page, page.getByRole("switch", { name: "Agent finished in the inbox" }));
    // a kind left out of the inbox is not announced either
    const system = page.getByRole("switch", { name: "Agent finished as a system notification" });
    await expect(system).toBeDisabled();
    await expect(system).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Escape");

    await finished(page.request, `Notify: finished ${run}`, "acme/api");
    await createReview(page.request, { title: `Notify: review ${run}` });
    await page.goto("/#/");
    await expect(waiting(page, `Notify: review ${run}`)).toHaveCount(1);
    await expect(update(page, `Notify: finished ${run}`)).toHaveCount(0);

    await openSettings(page);
    await saving(page, page.getByRole("switch", { name: "Agent finished in the inbox" }));
    await expect(page.getByRole("switch", { name: "Agent finished as a system notification" })).toBeEnabled();
    await page.keyboard.press("Escape");
    await finished(page.request, `Notify: finished again ${run}`, "acme/api");
    await page.goto("/#/");
    await expect(update(page, `Notify: finished again ${run}`)).toHaveCount(1);
  } finally {
    await page.request.patch(`${core}/api/v1/settings`, { data: { inbox: { show: { agent_finished: true } } } });
  }
});

test("a muted repository adds only what waits for you, until it is unmuted", async ({ page }) => {
  await clearInbox(page.request);
  const run = Date.now();
  const repo = `notify-${run}/web`;
  // the repository is known once something happened in it
  await finished(page.request, `Notify: before ${run}`, repo);
  try {
    await openSettings(page);
    await expect(page.getByText("None muted")).toBeVisible();
    await page.getByRole("button", { name: "Mute", exact: true }).click();
    await saving(
      page,
      page.getByRole("menu", { name: "Project or repository" }).getByRole("menuitemcheckbox", { name: repo }),
    );
    await page.keyboard.press("Escape");
    await expect(page.getByRole("button", { name: `Unmute ${repo}` })).toBeVisible();
    await page.keyboard.press("Escape");

    await finished(page.request, `Notify: muted ${run}`, repo);
    await finished(page.request, `Notify: elsewhere ${run}`, "acme/api");
    await createReview(page.request, { title: `Notify: muted review ${run}`, origin: { repo } });
    await page.goto("/#/");
    await expect(update(page, `Notify: elsewhere ${run}`)).toHaveCount(1);
    await expect(waiting(page, `Notify: muted review ${run}`)).toHaveCount(1);
    await expect(update(page, `Notify: muted ${run}`)).toHaveCount(0);

    await openSettings(page);
    await saving(page, page.getByRole("button", { name: `Unmute ${repo}` }));
    await expect(page.getByText("None muted")).toBeVisible();
    await page.keyboard.press("Escape");
    await finished(page.request, `Notify: unmuted ${run}`, repo);
    await page.goto("/#/");
    await expect(update(page, `Notify: unmuted ${run}`)).toHaveCount(1);
  } finally {
    await page.request.patch(`${core}/api/v1/settings`, { data: { inbox: { muted_repos: [] } } });
  }
});
