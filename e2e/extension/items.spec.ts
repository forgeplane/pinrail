// A work item added from the side panel, for the session's repository.

import { loadState, personToken } from "../helpers/state";
import { expect, test } from "./fixtures";
import { pairedPanel } from "./pairing";

const shots = process.env.PANEL_SHOTS;

test("a work item is added to the session's repository from the side panel", async ({
  context,
  worker,
  extensionId,
}) => {
  const { url } = loadState();
  // a session in a repository, as an agent's first status in its checkout starts it
  const started = await fetch(`${url}/api/v1/sessions/claude-code/item-${Date.now()}/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ kind: "start", text: "Fix the footer links", origin: { repo: "acme/site" } }),
  });
  expect(started.status).toBeLessThan(300);
  const panel = await pairedPanel(context, worker, extensionId, [
    "sessions:read",
    "sessions:message",
    "sessions:files",
    "browser:link",
    "items:write",
    "runs:control",
  ]);
  await expect(panel.getByRole("button", { name: "New session" })).toBeVisible();
  await panel.getByRole("button", { name: /Fix the footer links/ }).click();
  await panel.getByRole("button", { name: "Add work item" }).click();
  const form = panel.getByRole("form", { name: "Add work item" });
  await form.getByPlaceholder("Title").fill("Underline the footer links");
  if (shots) await panel.screenshot({ path: `${shots}/panel-add-item.png` });
  await form.getByRole("button", { name: "Add" }).click();
  await expect(panel.getByRole("status").filter({ hasText: /^Added [A-Z]+-\d+\.$/ })).toBeVisible();

  const { items } = (await (
    await fetch(`${url}/api/v1/items?status=open`, { headers: { Authorization: `Bearer ${personToken}` } })
  ).json()) as { items: { title: string }[] };
  expect(items.map((i) => i.title)).toContain("Underline the footer links");
});
