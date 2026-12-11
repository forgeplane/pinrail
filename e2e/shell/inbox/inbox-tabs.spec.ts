// The inbox's tabs: All, Waiting on you, Unread and History, under one
// filter bar.

import { expect, test } from "../fixtures";
import { checkIn, clearInbox, core, createReview, decide, shownIn, toggleFilter } from "../helpers";

const approved = { decisions: [{ id: 1, action: "accept" }], undecided: [] };
const tab = (page: import("@playwright/test").Page, name: string) =>
  page.getByRole("tablist", { name: "Inbox views" }).getByRole("tab", { name });

test("the old History address opens the History tab with its filters", async ({ page }) => {
  await clearInbox(page.request);
  const run = Date.now();
  const review = await createReview(page.request, { title: `Tabs: redirected ${run}` });
  await decide(page.request, review.id, approved);

  await page.goto(`/#/history?q=${run}`);
  await expect(page).toHaveURL(new RegExp(`#/\\?q=${run}&tab=history$`));
  await expect(tab(page, "History")).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("history-row")).toHaveText([new RegExp(`Tabs: redirected ${run}`)]);
  // the sidebar has no History entry of its own
  await expect(page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "History" })).toHaveCount(0);
});

test("switching tabs keeps the search and the project, and leaves the outcome behind", async ({ page }) => {
  await clearInbox(page.request);
  const run = Date.now();
  await createReview(page.request, { title: `Tabs: waiting ${run}` });
  const ended = await createReview(page.request, { title: `Tabs: ended ${run}` });
  await decide(page.request, ended.id, approved);

  await page.goto("/#/");
  await page.getByRole("searchbox", { name: "Search inbox" }).fill(String(run));
  await expect(page.getByTestId("review-row")).toHaveText([new RegExp(`Tabs: waiting ${run}`)]);
  // Outcome applies to the History tab only
  await expect(page.getByRole("button", { name: /Outcome/ })).toHaveCount(0);

  await tab(page, "History").click();
  await expect(page.getByRole("searchbox", { name: "Search history" })).toHaveValue(String(run));
  await expect(page.getByTestId("history-row")).toHaveText([new RegExp(`Tabs: ended ${run}`)]);
  expect(await shownIn(page, "Filter", "Outcome")).toBe("All outcomes");
  // the layout applies to the waiting tabs only
  await expect(page.getByRole("button", { name: "Display options" })).toHaveCount(0);

  await page.goto(`/#/?tab=history&q=${run}&status=withdrawn`);
  await expect(page.getByTestId("history-row")).toHaveCount(0);
  await tab(page, "All").click();
  await expect(page).toHaveURL(new RegExp(`#/\\?q=${run}$`));
  await expect(page.getByTestId("review-row")).toHaveText([new RegExp(`Tabs: waiting ${run}`)]);
});

test("the star filter lists the starred waiting reviews", async ({ page }) => {
  await clearInbox(page.request);
  const kept = await createReview(page.request, { title: "Tabs: starred and waiting" });
  await createReview(page.request, { title: "Tabs: waiting, no star" });
  expect((await page.request.put(`${core}/api/v1/reviews/${kept.id}/star`)).status()).toBe(204);

  await page.goto("/#/");
  await expect(page.getByTestId("review-row")).toHaveCount(2);
  await toggleFilter(page, "Starred");
  await expect(page).toHaveURL(/starred=1/);
  await expect(page.getByTestId("review-row")).toHaveText([/Tabs: starred and waiting/]);
});

test("⌘⇧H opens the History tab", async ({ page }) => {
  await page.goto("/#/");
  await expect(tab(page, "All")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+H" : "Control+Shift+H");
  await expect(page).toHaveURL(/#\/\?tab=history$/);
  await expect(tab(page, "History")).toHaveAttribute("aria-selected", "true");
});

test("the tabs count what the filters keep, and the title says how much of the whole it is", async ({ page }) => {
  await clearInbox(page.request);
  const first = await createReview(page.request, { title: "Counts: api", origin: { repo: "counts/api" } });
  await createReview(page.request, { title: "Counts: api again", origin: { repo: "counts/api" }, revises: first.id });
  await createReview(page.request, { title: "Counts: web", origin: { repo: "counts/web" } });
  await page.goto("/#/");
  // a new round of a review is one more round of the same review
  await expect(tab(page, "Waiting on you")).toContainText("2");
  await expect(page.getByTestId("inbox-total")).toHaveText("2");

  await page.goto("/#/?scope=counts%2Fweb");
  await expect(tab(page, "Waiting on you")).toContainText("1");
  await expect(page.getByTestId("inbox-total")).toHaveText("1 of 2");

  // the search counts as a filter too
  await page.goto("/#/");
  await page.getByLabel("Search inbox").fill("again");
  await expect(tab(page, "Waiting on you")).toContainText("1");
  await expect(page.getByTestId("inbox-total")).toHaveText("1 of 2");
});

test("the Kind and Plugin filters keep their kinds of update, and Clear filters shows them all", async ({ page }) => {
  await clearInbox(page.request);
  const run = Date.now();
  await createReview(page.request, { title: `Filters: review ${run}` });
  const asked = await page.request.post(`${core}/api/v1/reviews`, {
    data: {
      kind: "question",
      title: `Filters: question ${run}`,
      requested_by: "spec",
      origin: { repo: "acme/api" },
      payload: { questions: [{ id: "q1", question: "Ship it?", answer: "yes-no" }] },
    },
  });
  expect(asked.status(), await asked.text()).toBe(201);
  await page.goto("/#/");
  const rows = page.getByTestId("review-row").filter({ hasText: `${run}` });
  await expect(rows).toHaveCount(2);

  await checkIn(page, "Kind", "Questions");
  await expect(rows).toHaveText([new RegExp(`Filters: question ${run}`)]);
  await expect(page.getByTestId("filter-chip")).toHaveText(["Kind: Questions"]);
  await expect(page).toHaveURL(/kind=question_asked/);

  // a second kind adds to the first
  await checkIn(page, "Kind", "Reviews");
  await expect(rows).toHaveCount(2);

  await page.goto("/#/");
  await checkIn(page, "Plugin", "list");
  await expect(rows).toHaveText([new RegExp(`Filters: review ${run}`)]);

  // with nothing left, the empty list offers to clear the filters
  await checkIn(page, "Kind", "Questions");
  await expect(rows).toHaveCount(0);
  await expect(page.getByText("No matching notifications")).toBeVisible();
  await expect(page.getByTestId("filter-chip")).toHaveText(["Kind: Questions", "Plugin: list"]);
  await page.locator(".chrome-button", { hasText: "Clear filters" }).click();
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId("filter-chip")).toHaveCount(0);
});
