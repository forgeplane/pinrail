// Pinning a session: from a sidebar row's menu and the session header's,
// the Pinned group at the top of the sidebar, live updates, and archiving,
// which unpins it.

import { expect, test, type APIRequestContext, type Page } from "../fixtures";
import { core, sessionId } from "../helpers";

let n = 0;
const fresh = () => `s-pin-${Date.now()}-${++n}`;

async function started(request: APIRequestContext, session: string, title: string) {
  const response = await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: { kind: "start", text: title, origin: { repo: "acme/pins" } },
  });
  expect(response.status(), await response.text()).toBe(200);
  return sessionId(request, "claude-code", session);
}

const sidebar = (page: Page) => page.getByRole("region", { name: "Repositories" });
/** The sidebar's first group. */
const firstGroup = (page: Page) => sidebar(page).locator(".sidebar-group").first();
const row = (page: Page, title: string) => sidebar(page).locator(".sidebar-session-item").filter({ hasText: title });

test("a session pinned from its sidebar row moves to the Pinned group, and is unpinned from its header", async ({
  page,
}) => {
  const run = Date.now();
  const title = `Pin: long work ${run}`;
  const id = await started(page.request, fresh(), title);
  await started(page.request, fresh(), `Pin: newer ${run}`);
  await page.goto("/#/");
  await expect(row(page, title)).toHaveCount(1);

  await row(page, title).getByTestId("sidebar-session-menu").click();
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await expect(page.getByText(`Pinned ${title}`)).toBeVisible();
  await expect(firstGroup(page).getByTestId("sidebar-group-name")).toHaveText("Pinned");
  await expect(firstGroup(page).locator(".sidebar-session-item").filter({ hasText: title })).toHaveCount(1);
  await expect(row(page, title)).toHaveCount(1);
  await expect(row(page, title).getByTestId("sidebar-session-pin")).toBeVisible();

  // the session's header menu offers Unpin, which takes it out of the group
  await page.goto(`/#/sessions/claude-code/${id}`);
  const thread = page.getByTestId("thread");
  await thread.getByRole("button", { name: "Session actions" }).click();
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  await expect(page.getByText(`Unpinned ${title}`)).toBeVisible();
  await expect(row(page, title).getByTestId("sidebar-session-pin")).toHaveCount(0);
  await expect(
    sidebar(page)
      .getByTestId("sidebar-group-name")
      .filter({ hasText: /^Pinned$/ }),
  ).toHaveCount(0);
});

test("a pin made elsewhere shows at once, and archiving the session unpins it", async ({ page }) => {
  const run = Date.now();
  const title = `Pin: elsewhere ${run}`;
  const id = await started(page.request, fresh(), title);
  await page.goto("/#/");
  await expect(row(page, title)).toHaveCount(1);

  const pinned = await page.request.put(`${core}/api/v1/sessions/claude-code/${id}/pin`);
  expect(pinned.status()).toBe(204);
  await expect(row(page, title).getByTestId("sidebar-session-pin")).toBeVisible();
  await expect(firstGroup(page).locator(".sidebar-session-item").filter({ hasText: title })).toHaveCount(1);

  await row(page, title).getByTestId("sidebar-session-menu").click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(row(page, title)).toHaveCount(0);
  const session = await (await page.request.get(`${core}/api/v1/sessions/claude-code/${id}`)).json();
  expect(session.session.pinned_at).toBeNull();
});
