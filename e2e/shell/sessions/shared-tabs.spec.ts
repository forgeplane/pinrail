// The browser tabs a paired extension shares with a session show in the
// session's header, in a chip that opens a menu of them, where each can
// be stopped. The test
// plays the extension: it pairs, opens the browser link and shares a tab.

import { createHash, randomBytes } from "node:crypto";
import { expect, test, type APIRequestContext } from "../fixtures";
import { core, sessionId } from "../helpers";

const origin = "chrome-extension://njhbicmfpplaomkcjfhilpoalfbcgkjp";
const shots = process.env.PANEL_SHOTS;

/** Pairs an extension that may open the browser link, and answers its token. */
async function pair(request: APIRequestContext): Promise<string> {
  const secret = randomBytes(32).toString("hex");
  const scopes = ["sessions:read", "browser:link"];
  const asked = await request.post(`${core}/api/v1/browser/pairings`, {
    headers: { origin },
    data: {
      name: "Pinrail",
      browser: "Chrome on macOS",
      scopes,
      secret_digest: createHash("sha256").update(secret).digest("hex"),
    },
  });
  expect(asked.status(), await asked.text()).toBe(201);
  const { id } = (await asked.json()) as { id: string };
  const approved = await request.post(`${core}/api/v1/browser/pairings/${id}/approve`, { data: { scopes } });
  expect(approved.status(), await approved.text()).toBe(201);
  const waited = await request.get(`${core}/api/v1/browser/pairings/${id}/wait?timeout=5`, {
    headers: { origin, authorization: `Bearer ${secret}` },
  });
  return ((await waited.json()) as { token: string }).token;
}

/** Opens the browser link as the extension does, sharing `tabs`. Answers the socket and what the core sends on it. */
async function link(request: APIRequestContext, token: string, tabs: unknown[]) {
  const ticket = await request.post(`${core}/api/v1/browser/link/tickets`, {
    headers: { origin, authorization: `Bearer ${token}`, "content-type": "application/json" },
  });
  expect(ticket.status(), await ticket.text()).toBe(201);
  const socket = new WebSocket(
    `${core.replace("http", "ws")}/api/v1/browser/link?ticket=${((await ticket.json()) as { ticket: string }).ticket}`,
  );
  const heard: { t: string; tab?: number }[] = [];
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data)) as { t: string };
    heard.push(message);
    if (message.t === "hello") socket.send(JSON.stringify({ t: "hello", v: 1, tabs }));
  });
  await expect.poll(() => heard.map((message) => message.t)).toContain("hello");
  return { socket, heard };
}

test("a tab shared with a session shows in its header until the person stops sharing it", async ({ page, request }) => {
  const agentSession = `s-tabs-${Date.now()}`;
  const started = await request.post(`${core}/api/v1/sessions/claude-code/${agentSession}/status`, {
    data: { kind: "start", text: "Fix the checkout" },
  });
  expect(started.status()).toBeLessThan(300);
  const id = await sessionId(request, "claude-code", agentSession);
  await page.goto(`/#/sessions/claude-code/${agentSession}`);
  await expect(page.getByRole("heading", { name: "Fix the checkout" })).toBeVisible();
  await expect(page.getByTestId("shared-tabs")).toHaveCount(0);
  const height = await page.locator(".thread-head").evaluate((el) => el.getBoundingClientRect().height);

  const token = await pair(request);
  const tab = {
    tab: 7,
    sessions: [{ agent: "claude-code", session: id, actions: false, redact: true }],
    url: "http://localhost:5173/cart",
    title: "Shop",
  };
  const { socket, heard } = await link(request, token, [{ ...tab, state: "shared" }]);
  try {
    const chips = page.getByTestId("shared-tabs");
    await expect(chips).toContainText("localhost:5173");
    // the header keeps its height, so the terminal under it keeps its size
    expect(await page.locator(".thread-head").evaluate((el) => el.getBoundingClientRect().height)).toBe(height);
    if (shots) await page.screenshot({ path: `${shots}/app-shared-tab.png` });
    if (shots) await page.locator(".thread-head").screenshot({ path: `${shots}/app-shared-tab-header.png` });

    // the tab moves to another site, and the chip says that sharing is paused
    socket.send(JSON.stringify({ t: "tabs", tabs: [{ ...tab, url: "https://example.com/", state: "paused" }] }));
    await expect(chips).toContainText("example.com");
    await expect(chips).toContainText("paused");

    await chips.getByRole("button").click();
    if (shots) await page.screenshot({ path: `${shots}/app-shared-tab-menu.png` });
    await page.getByRole("menuitem", { name: "Stop sharing example.com" }).click();
    await expect(chips).toHaveCount(0);
    // the extension is told to let go of the tab
    await expect.poll(() => heard).toContainEqual({ t: "unshare", tab: 7, agent: "claude-code", session: id });
  } finally {
    socket.close();
  }
});
