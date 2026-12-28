import { pinrail } from "../helpers/pinrail";
import { loadState, personToken } from "../helpers/state";
import { expect, test } from "./fixtures";
import { pairedPanel, pairingWithCode } from "./pairing";

const agent = (id: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id });
const shots = process.env.PANEL_SHOTS;
const person = { Authorization: `Bearer ${personToken}`, "Content-Type": "application/json" };

test("the side panel pairs once approved in the app, and messages an agent", async ({
  context,
  extensionId,
  worker,
}) => {
  const { url, port } = loadState();
  await worker.evaluate((port) => chrome.storage.local.set({ port }), port);
  const sessionId = `panel-${Date.now()}`;
  expect(pinrail(["status", "--start", "Fix the header"], { env: agent(sessionId) }).code).toBe(0);

  const panel = await context.newPage();
  // a side panel's width
  await panel.setViewportSize({ width: 400, height: 720 });
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  if (shots) await panel.screenshot({ path: `${shots}/panel-connect.png` });
  await panel.getByRole("button", { name: "Connect to Pinrail" }).click();
  if (shots) await panel.screenshot({ path: `${shots}/panel-code.png` });
  const code = (await panel.getByTestId("pairing-code").textContent())!.trim();
  let id: string | undefined;
  await expect.poll(async () => (id = await pairingWithCode(url, code))).toBeTruthy();
  const approved = await fetch(`${url}/api/v1/browser/pairings/${id}/approve`, {
    method: "POST",
    headers: person,
    body: JSON.stringify({ scopes: ["sessions:read", "sessions:message", "sessions:files", "browser:link"] }),
  });
  expect(approved.status, await approved.text()).toBeLessThan(300);

  await expect(panel.locator("#status")).toHaveAttribute("title", /^Connected to Pinrail /);
  await expect(panel.getByRole("button", { name: /Fix the header/ })).toBeVisible();
  if (shots) await panel.screenshot({ path: `${shots}/panel-sessions.png` });
  await panel.getByRole("button", { name: /Fix the header/ }).click();
  await expect(panel.getByRole("heading", { level: 2 })).toBeVisible();
  await panel.getByRole("textbox", { name: "Message to the agent" }).fill("Make the header sticky");
  await panel.getByRole("button", { name: "Send" }).click();
  // it waits above the message box until the agent receives it
  const waiting = panel.getByTestId("waiting-message");
  await expect(waiting).toContainText("Make the header sticky");
  await expect(waiting).toContainText("with its next status");

  // the agent's next status delivers the message, and the panel says so
  const status = pinrail(["status", "Reading the header"], { env: agent(sessionId) });
  expect(status.stdout).toContain("Make the header sticky");
  await expect(waiting).toHaveCount(0);
  await expect(panel.getByTestId("sent-message")).toContainText("Make the header sticky");
  await expect(panel.getByTestId("sent-message")).toContainText("Delivered");
  if (shots) await panel.screenshot({ path: `${shots}/panel-session.png` });

  // what the agent writes is Markdown, rendered as the app renders it
  const note = 'It works:\n\n| Script | Result |\n| --- | --- |\n| `document.title` | `"Shop"` |\n\n<b>raw</b>';
  expect(pinrail(["status", "--note", note], { env: agent(sessionId) }).code).toBe(0);
  const table = panel.getByRole("table");
  await expect(table.getByRole("columnheader")).toHaveText(["Script", "Result"]);
  await expect(table.getByRole("cell").first().locator("code")).toHaveText("document.title");
  // raw HTML shows as text
  await expect(panel.getByText("<b>raw</b>")).toBeVisible();
  if (shots) await panel.screenshot({ path: `${shots}/panel-markdown.png` });

  // the message box grows with its text, and Enter sends it
  const box = panel.getByRole("textbox", { name: "Message to the agent" });
  await box.click();
  await panel.keyboard.type("Keep the logo");
  await panel.keyboard.press("Shift+Enter");
  await panel.keyboard.type("and drop the border");
  await expect(panel.locator(".compose")).toHaveClass(/is-wide/);
  if (shots) await panel.screenshot({ path: `${shots}/panel-compose.png` });
  await panel.keyboard.press("Enter");
  await expect(panel.getByTestId("waiting-message")).toContainText("Keep the logo\nand drop the border");
  await expect(box).toHaveText("");
  await expect(panel.locator(".compose")).not.toHaveClass(/is-wide/);
});

test("messages show as Markdown while they wait and in the thread, with a review by its name", async ({
  context,
  worker,
  extensionId,
}) => {
  const session = `markdown-${Date.now()}`;
  const env = agent(session);
  expect(pinrail(["status", "--start", "Fix the cart"], { env }).code).toBe(0);
  const data = JSON.stringify({ groups: [{ title: "Cart", items: [{ id: 1, title: "Keep the total" }] }] });
  const submitted = pinrail(["submit", "list", "--title", "Plan for the cart", "--data", data], { env });
  const review = /r_[0-9A-Z]{26}/.exec(submitted.stdout + submitted.stderr)![0];
  const panel = await pairedPanel(context, worker, extensionId, [
    "sessions:read",
    "sessions:message",
    "sessions:files",
    "browser:link",
  ]);
  await panel.getByRole("button", { name: /Fix the cart/ }).click();
  const text = `**Two fixes** in \`cart.ts\`, as ${review} says:\n\n1. Keep the total\n2. Show the tax\n\nThen stop.`;
  await panel.getByRole("textbox", { name: "Message to the agent" }).fill(text);
  await panel.getByRole("button", { name: "Send" }).click();

  // one line, without its marks, which a click opens whole
  const waiting = panel.getByTestId("waiting-message");
  const line = waiting.getByRole("button", { name: /^Two fixes/ });
  await expect(line.locator("strong")).toHaveText("Two fixes");
  await expect(line).toContainText("Plan for the cart");
  await expect(line).not.toContainText("**");
  expect((await waiting.boundingBox())!.height).toBeLessThan(30);
  await line.hover();
  await expect(panel.getByRole("tooltip")).toContainText("Waiting for the agent's next status");
  if (shots) await panel.screenshot({ path: `${shots}/panel-queue-tip.png` });
  await line.click();
  const open = panel.getByTestId("waiting-message-open");
  await expect(open.getByRole("listitem")).toHaveText(["Keep the total", "Show the tax"]);
  await expect(open.getByRole("link", { name: "Plan for the cart" })).toBeVisible();
  if (shots) await panel.screenshot({ path: `${shots}/panel-queue-open.png` });
  await open.getByText("Then stop.").click();
  await expect(open).toHaveCount(0);

  // the same once the agent has it, and in what the agent writes
  expect(pinrail(["status", "--note", `Did what ${review} says.`], { env }).code).toBe(0);
  const sent = panel.getByTestId("sent-message");
  await expect(sent.locator("strong")).toHaveText("Two fixes");
  await expect(sent.getByRole("link", { name: "Plan for the cart" })).toBeVisible();
  await expect(panel.getByText("Did what")).toHaveText("Did what Plan for the cart says.");
  if (shots) await panel.screenshot({ path: `${shots}/panel-messages.png` });
});

test("the side panel goes back to Connect when the browser is removed in the app", async ({
  context,
  extensionId,
  worker,
}) => {
  const { url, port } = loadState();
  // the person removes every paired browser in the app
  const listed = await fetch(`${url}/api/v1/browser/extensions`, { headers: person });
  expect(listed.status).toBe(200);
  const { extensions } = (await listed.json()) as { extensions: { id: string }[] };
  for (const { id } of extensions) {
    const removed = await fetch(`${url}/api/v1/browser/extensions/${id}`, { method: "DELETE", headers: person });
    expect(removed.status, await removed.text()).toBeLessThan(300);
  }
  console.log("REMOVED", extensions.length);

  await worker.evaluate((port) => chrome.storage.local.set({ port, token: "pr_removed" }), port);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await expect(panel.getByRole("button", { name: "Connect to Pinrail" })).toBeVisible();
  await expect.poll(() => worker.evaluate(() => chrome.storage.local.get("token"))).toEqual({});
});
