// Deleting an agent's session from its thread's menu: the dialog that asks
// first, and what the deletion takes with it.

import { expect, test } from "../fixtures";
import { clearInbox, core, sessionId } from "../helpers";

let n = 0;
const fresh = () => `s-delete-${Date.now()}-${++n}`;

test("a session deleted from its thread's menu goes, with the question that waited", async ({ page }) => {
  await clearInbox(page.request);
  const session = fresh();
  const kept = fresh();
  for (const [s, text] of [
    [session, `Delete: the work ${session}`],
    [kept, `Delete: another ${kept}`],
  ]) {
    const status = await page.request.post(`${core}/api/v1/sessions/claude-code/${s}/status`, {
      data: { text, kind: "start" },
    });
    expect(status.status(), await status.text()).toBe(200);
  }
  const asked = await page.request.post(`${core}/api/v1/reviews`, {
    data: {
      kind: "question",
      title: "Delete: ship it?",
      requested_by: "claude-code",
      session,
      payload: { questions: [{ id: "q1", question: "Ship it?", answer: "yes-no" }] },
    },
  });
  expect(asked.status(), await asked.text()).toBe(201);
  const { id: question } = (await asked.json()) as { id: string };
  const id = await sessionId(page.request, "claude-code", session);

  await page.goto(`/#/sessions/claude-code/${id}`);
  const thread = page.getByTestId("thread");
  await expect(thread.getByText("Delete: ship it?").first()).toBeVisible();
  const ask = page.getByRole("dialog", { name: /^Delete .*\?$/ });

  // Keep it closes the dialog and deletes nothing
  await thread.getByRole("button", { name: "Session actions" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await expect(ask).toContainText("This cannot be undone.");
  await ask.getByRole("button", { name: "Keep it" }).click();
  await expect(ask).toHaveCount(0);
  expect((await page.request.get(`${core}/api/v1/sessions/claude-code/${id}`)).status()).toBe(200);

  await thread.getByRole("button", { name: "Session actions" }).click();
  await page.getByRole("menuitem", { name: "Delete…" }).click();
  await ask.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText(/^Deleted /)).toBeVisible();
  // its page closes, and the Sessions page lists only the other session
  await expect(page).toHaveURL(/#\/sessions$/);
  const rows = page.getByTestId("session-row");
  await expect(rows.filter({ hasText: `Delete: another ${kept}` })).toHaveCount(1);
  await expect(rows.filter({ hasText: `Delete: the work ${session}` })).toHaveCount(0);
  expect((await page.request.get(`${core}/api/v1/sessions/claude-code/${id}`)).status()).toBe(404);
  const withdrawn = await (await page.request.get(`${core}/api/v1/reviews/${question}`)).json();
  expect(withdrawn.status).toBe("withdrawn");
});
