// A session's thread opens at its newest message, and stays there while
// what it shows finishes laying out.

import { expect, test, type APIRequestContext, type Page } from "../fixtures";
import { core, laidOut } from "../helpers";

let n = 0;
const fresh = () => `s-scroll-${Date.now()}-${++n}`;

async function report(request: APIRequestContext, session: string, text: string, kind?: string) {
  const response = await request.post(`${core}/api/v1/sessions/claude-code/${session}/status`, {
    data: kind ? { text, kind } : { text },
  });
  expect(response.status(), await response.text()).toBe(200);
}

/** How far the timeline is from its end, in pixels. */
const fromEnd = (page: Page) =>
  page.locator(".thread-items").evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop));

test("a session opens at its newest message, under a long waiting question", async ({ page, request }) => {
  const session = fresh();
  await report(request, session, "Fix the scrolling", "start");
  for (let i = 0; i < 12; i++) await report(request, session, `Step ${i + 1} of the work`);
  const diff = ["```diff", "--- a/x.ts", "+++ b/x.ts", "@@ -1,40 +1,40 @@"]
    .concat(Array.from({ length: 40 }, (_, i) => `-old line ${i}\n+new line ${i}`))
    .concat("```")
    .join("\n");
  const asked = await request.post(`${core}/api/v1/reviews`, {
    data: {
      kind: "question",
      title: "Commit it?",
      requested_by: "claude-code",
      session,
      payload: { questions: [{ id: "q1", question: "Commit it?", answer: "yes-no", context: diff }] },
    },
  });
  expect(asked.status(), await asked.text()).toBe(201);

  await page.goto(`/#/sessions/claude-code/${session}`);
  await expect(page.getByText("Commit it?").first()).toBeVisible();
  // once everything has laid out, the end still shows
  await laidOut(page.locator(".thread-items"));
  expect(await fromEnd(page)).toBeLessThan(2);
});

test("a long session opens at its newest message once its replies fold", async ({ page, request }) => {
  const session = fresh();
  await report(request, session, "Fix the scrolling", "start");
  // more entries than are drawn first, each reply long enough to fold
  // under Show more once it has laid out
  const reply = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the reply.`).join("\n\n");
  for (let i = 0; i < 80; i++) {
    for (const data of [
      { event: "prompt", detail: { prompt: `Question ${i + 1}` } },
      { event: "turn_ended", end: "done", detail: { reply } },
    ]) {
      const response = await request.post(`${core}/api/v1/sessions/claude-code/${session}/reports`, { data });
      expect(response.status(), await response.text()).toBeLessThan(300);
    }
  }

  await page.goto(`/#/sessions/claude-code/${session}`);
  await expect(page.getByText("Question 80")).toBeVisible();
  // the replies fold as they lay out, slower under load, and the end
  // stays in view
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);

  // scrolled up, it stays there
  await page.locator(".thread-items").evaluate((el) => (el.scrollTop -= 1000));
  await laidOut(page.locator(".thread-items"));
  expect(await fromEnd(page)).toBeGreaterThan(900);
});

test("the newest message stays in view as the agent reports, until the person scrolls up", async ({
  page,
  request,
}) => {
  const session = fresh();
  await report(request, session, "Fix the scrolling", "start");
  for (let i = 0; i < 20; i++) await report(request, session, `Step ${i + 1} of the work`);
  await page.goto(`/#/sessions/claude-code/${session}`);
  await expect(page.getByText("Step 20 of the work")).toBeVisible();

  await report(request, session, "Step 21 of the work");
  await expect(page.getByText("Step 21 of the work")).toBeVisible();
  await expect.poll(() => fromEnd(page)).toBeLessThan(2);

  // scrolled up, the thread stays where the person put it
  await page.locator(".thread-items").evaluate((el) => (el.scrollTop = 0));
  await report(request, session, "Step 22 of the work");
  await expect(page.getByText("Step 22 of the work")).toBeAttached();
  await laidOut(page.locator(".thread-items"));
  expect(await page.locator(".thread-items").evaluate((el) => el.scrollTop)).toBe(0);
});

test("a question opened by its address is in view, in a session where it is the only review", async ({
  page,
  request,
}) => {
  const session = fresh();
  await report(request, session, "Fix the scrolling", "start");
  for (let i = 0; i < 40; i++) await report(request, session, `Step ${i + 1} of the work`, i % 2 ? "step" : "note");
  const asked = await request.post(`${core}/api/v1/reviews`, {
    data: {
      kind: "question",
      title: "Ship it?",
      requested_by: "claude-code",
      session,
      payload: { questions: [{ id: "q1", question: "Ship it?", answer: "yes-no" }] },
    },
  });
  expect(asked.status(), await asked.text()).toBe(201);
  // more after it, so that it can be scrolled to the top
  for (let i = 0; i < 30; i++) await report(request, session, `Later note ${i + 1}`, "note");
  const { id } = (await asked.json()) as { id: string };

  await page.goto(`/#/reviews/${id}`);
  const set = page.locator(`#set-${id}`);
  await expect(set).toBeVisible();
  await laidOut(page.locator(".thread-items"));
  // at the top of the timeline, not under the chat box
  const top = await set.evaluate((el) => {
    const timeline = el.closest(".thread-items")!;
    return el.getBoundingClientRect().top - timeline.getBoundingClientRect().top;
  });
  expect(top).toBeGreaterThanOrEqual(-1);
  expect(top).toBeLessThan(50);
});

test("opening a work item from the details keeps the thread where it was", async ({ page, request }) => {
  const session = fresh();
  await report(request, session, "Fix the scrolling", "start");
  // replies that fold under Show more, which they measure again as the
  // thread narrows
  const reply = Array.from(
    { length: 6 },
    (_, i) =>
      `Line ${i + 1} of a reply, ${"long enough to take more lines in a narrow thread than in a wide one, ".repeat(3)}`,
  ).join("\n\n");
  for (let i = 0; i < 40; i++)
    for (const data of [
      { event: "prompt", detail: { prompt: `Question ${i + 1}` } },
      { event: "turn_ended", end: "done", detail: { reply } },
    ]) {
      const response = await request.post(`${core}/api/v1/sessions/claude-code/${session}/reports`, { data });
      expect(response.status(), await response.text()).toBeLessThan(300);
    }
  const repo = `scroll-${Date.now()}/repo`;
  const added = await request.post(`${core}/api/v1/items`, {
    data: { repo, title: "The item it works on", by: "claude-code", session },
  });
  expect(added.status(), await added.text()).toBe(201);
  const { key } = (await added.json()) as { key: string };
  await request.patch(`${core}/api/v1/items/${key}`, { data: { by: "claude-code", session, claim: "claim" } });

  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/#/sessions/claude-code/${session}`);
  await expect(page.getByText("Question 40", { exact: true })).toBeVisible();
  const items = page.locator(".thread-items");
  await items.evaluate((el) => (el.scrollTop -= 1500));
  await laidOut(items);
  const top = () =>
    items.evaluate((el) => {
      const view = el.getBoundingClientRect().top;
      const kid = [...el.children].find((k) => k.getBoundingClientRect().bottom > view)!;
      return {
        note: kid.textContent?.match(/Question \d+/)?.[0],
        offset: Math.round(kid.getBoundingClientRect().top - view),
      };
    });
  const before = await top();

  await page.getByTestId("thread-work-item").first().click();
  await expect(page).toHaveURL(/item=/);
  await laidOut(items);
  const after = await top();
  expect(after.note).toBe(before.note);
  expect(Math.abs(after.offset - before.offset)).toBeLessThan(3);
});

test("a question opened in a long session draws from it on, and the older entries as the person scrolls up", async ({
  page,
  request,
}) => {
  const session = fresh();
  await report(request, session, "The oldest note of the session.", "note");
  for (let i = 0; i < 150; i++) await report(request, session, `Note ${i + 1} before the question`, "note");
  const asked = await request.post(`${core}/api/v1/reviews`, {
    data: {
      kind: "question",
      title: "Ship it?",
      requested_by: "claude-code",
      session,
      payload: { questions: [{ id: "q1", question: "Ship it?", answer: "yes-no" }] },
    },
  });
  expect(asked.status(), await asked.text()).toBe(201);
  const { id } = (await asked.json()) as { id: string };
  for (let i = 0; i < 20; i++) await report(request, session, `Note ${i + 1} after the question`, "note");

  await page.goto(`/#/reviews/${id}`);
  await expect(page.locator(`#set-${id}`)).toBeInViewport();
  await expect(page.getByText("The oldest note of the session.")).toHaveCount(0);
  await expect
    .poll(async () => {
      await page.locator(".thread-items").evaluate((el) => (el.scrollTop = 0));
      return page.getByText("The oldest note of the session.").count();
    })
    .toBe(1);
});
