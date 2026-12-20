// An agent's own tabs: with the setting on, `pinrail browser open` opens a
// tab in the person's browser, in a tab group named after the session,
// shared with the session with actions allowed, and `close` closes it.
import { pinrail, pinrailJson, pinrailWhileLoading } from "../helpers/pinrail";
import { loadState, personToken } from "../helpers/state";
import { expect, test } from "./fixtures";
import { pair } from "./pairing";

const agent = (id: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: id });

/** Turns the setting that lets agents open tabs on or off, as the person does in Settings. */
async function letAgentsOpenTabs(on: boolean) {
  const response = await fetch(`${loadState().url}/api/v1/settings`, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${personToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ browser: { agent_tabs: on } }),
  });
  expect(response.ok).toBe(true);
}

test.afterEach(() => letAgentsOpenTabs(false));

test("an agent opens a tab of its own in the session's tab group, acts in it and closes it", async ({
  extensionId,
  site,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
  const env = agent(`agent-tabs-${Date.now()}`);
  expect(pinrail(["status", "--start", "Test the shop page"], { env }).code).toBe(0);
  const url = `${site.url}/shop.html`;

  // off until the person turns it on, and the error says where
  const refused = pinrail(["browser", "open", url], { env });
  expect(refused.code).toBe(2);
  expect(refused.stderr).toContain("Let agents open tabs");

  await letAgentsOpenTabs(true);
  // the extension checks the setting with each alarm; this one fires at once
  await worker.evaluate(() => chrome.alarms.create("check-now", { when: Date.now() }));
  // the link opens a moment after the alarm
  let opened: { tab: number; url: string } | undefined;
  await expect
    .poll(async () => (opened = await pinrailWhileLoading(["browser", "open", url], env).catch(() => undefined)), {
      timeout: 15_000,
    })
    .toBeDefined();
  const tab = String(opened!.tab);

  // the checks run in a tab in the background too
  expect(pinrailJson(["browser", "a11y", "form.cart", "--tab", tab], { env }).problems).toEqual([]);

  // in the background, in a group named after the session
  const placed = await worker.evaluate(async (id) => {
    const tab = await chrome.tabs.get(id);
    const group = tab.groupId === -1 ? null : await chrome.tabGroups.get(tab.groupId);
    return { active: tab.active, group: group?.title };
  }, opened!.tab);
  expect(placed).toEqual({ active: false, group: "Test the shop page" });

  // shared with the session with actions allowed, and read from its first load
  const listed = pinrailJson(["browser", "tabs"], { env }).tabs;
  // light capture, as the extension has the site's access
  expect(listed).toEqual([expect.objectContaining({ id: tab, actions: true, capture: "light" })]);
  expect(pinrailJson(["browser", "eval", "document.title", "--tab", tab], { env }).value).toBe("Shop");
  await expect
    .poll(() => pinrailJson(["browser", "network", "--failed", "--tab", tab], { env }).requests.length)
    .toBeGreaterThan(0);

  // a second tab goes into the same group
  const second = await pinrailWhileLoading(["browser", "open", `${site.url}/themes.html`], env);
  const groups = await worker.evaluate(
    async (ids) => (await Promise.all(ids.map((id) => chrome.tabs.get(id)))).map((t) => t.groupId),
    [opened!.tab, second.tab],
  );
  expect(groups[0]).toBe(groups[1]);

  expect(pinrail(["browser", "close", "--tab", tab], { env }).code).toBe(0);
  await expect
    .poll(() => worker.evaluate(async (id) => (await chrome.tabs.get(id).catch(() => null)) === null, opened!.tab))
    .toBe(true);
  expect(pinrailJson(["browser", "tabs"], { env }).tabs.map((t: { id: string }) => t.id)).toEqual([String(second.tab)]);
});

test("a session's own tabs close when it is archived, except one the person moved out of its group", async ({
  extensionId,
  site,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
  const id = `agent-tabs-end-${Date.now()}`;
  const env = agent(id);
  expect(pinrail(["status", "--start", "Test the themes page"], { env }).code).toBe(0);
  await letAgentsOpenTabs(true);
  await worker.evaluate(() => chrome.alarms.create("check-now", { when: Date.now() }));
  let kept: { tab: number } | undefined;
  await expect
    .poll(
      async () =>
        (kept = await pinrailWhileLoading(["browser", "open", `${site.url}/shop.html`], env).catch(() => undefined)),
      { timeout: 15_000 },
    )
    .toBeDefined();
  const closed = await pinrailWhileLoading(["browser", "open", `${site.url}/themes.html`], env);

  // the person drags the first out of the group: it is theirs now, once
  // the extension has seen it move, and the agent cannot close it
  await worker.evaluate((tab) => chrome.tabs.ungroup(tab), kept!.tab);
  await expect
    .poll(
      () => pinrailJson(["browser", "tabs"], { env }).tabs.find((t: { id: string }) => t.id === String(kept!.tab))?.own,
    )
    .toBe(false);
  expect(pinrail(["browser", "close", "--tab", String(kept!.tab)], { env }).stderr).toContain(
    "This tab is the person's",
  );

  // the person archives the session in the app, which names it by Pinrail's id
  const person = { Authorization: `Bearer ${personToken}` };
  const { sessions } = await (await fetch(`${loadState().url}/api/v1/sessions`, { headers: person })).json();
  const session = sessions.find((s: { agent_session: string | null }) => s.agent_session === id);
  const archived = await fetch(`${loadState().url}/api/v1/sessions/claude-code/${session.id}/archive`, {
    method: "PUT",
    headers: person,
  });
  expect(archived.status).toBe(204);
  const open = (tab: number) =>
    worker.evaluate(async (id) => (await chrome.tabs.get(id).catch(() => null)) !== null, tab);
  await expect.poll(() => open(closed.tab)).toBe(false);
  expect(await open(kept!.tab)).toBe(true);
});

test("the side panel lists the tabs the session's agent opened, and Close closes one", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
  const env = agent(`agent-tabs-panel-${Date.now()}`);
  expect(pinrail(["status", "--start", "Check the shop's prices"], { env }).code).toBe(0);
  await letAgentsOpenTabs(true);
  await worker.evaluate(() => chrome.alarms.create("check-now", { when: Date.now() }));
  let opened: { tab: number } | undefined;
  await expect
    .poll(
      async () =>
        (opened = await pinrailWhileLoading(["browser", "open", `${site.url}/shop.html`], env).catch(() => undefined)),
      { timeout: 15_000 },
    )
    .toBeDefined();

  // the panel beside a page of the person's
  const page = await context.newPage();
  await page.goto(`${site.url}/themes.html`);
  const tabId = await worker.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 400, height: 720 });
  await panel.goto(`chrome-extension://${extensionId}/panel.html?tab=${tabId}`);
  await panel.getByRole("button", { name: /Check the shop's prices/ }).click();

  const list = panel.getByRole("region", { name: "The agent's tabs" });
  await expect(list.getByRole("button", { name: "Shop", exact: true })).toBeVisible();
  if (process.env.PANEL_SHOTS) await panel.screenshot({ path: `${process.env.PANEL_SHOTS}/agent-tabs.png` });
  await list.getByRole("button", { name: "Close Shop" }).click();
  await expect(list).toHaveCount(0);
  expect(await worker.evaluate(async (id) => (await chrome.tabs.get(id).catch(() => null)) === null, opened!.tab)).toBe(
    true,
  );
});

test("an agent's tab uses light capture where Pinrail has the site's access, and the agent turns full capture on and off", async ({
  extensionId,
  site,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
  const env = agent(`agent-tabs-capture-${Date.now()}`);
  expect(pinrail(["status", "--start", "Read the shop's responses"], { env }).code).toBe(0);
  await letAgentsOpenTabs(true);
  await worker.evaluate(() => chrome.alarms.create("check-now", { when: Date.now() }));
  let local: { tab: number; capture: string } | undefined;
  await expect
    .poll(
      async () =>
        (local = await pinrailWhileLoading(["browser", "open", `${site.url}/shop.html`], env).catch(() => undefined)),
      { timeout: 15_000 },
    )
    .toBeDefined();
  expect(local!.capture).toBe("light");
  const tab = String(local!.tab);
  const capture = () =>
    pinrailJson(["browser", "tabs"], { env }).tabs.find((t: { id: string }) => t.id === tab).capture;
  expect(pinrailJson(["browser", "capture", "full", "--tab", tab], { env }).capture).toBe("full");
  expect(capture()).toBe("full");
  expect(pinrailJson(["browser", "capture", "light", "--tab", tab], { env }).capture).toBe("light");
  expect(capture()).toBe("light");
});

test.describe("with site access limited to localhost", () => {
  test.use({ localOnly: true });

  test("an agent's tab on a site Pinrail has no access to uses full capture, which stays", async ({
    extensionId,
    site,
    worker,
  }) => {
    await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
    const env = agent(`agent-tabs-no-access-${Date.now()}`);
    expect(pinrail(["status", "--start", "Read the shop's responses"], { env }).code).toBe(0);
    await letAgentsOpenTabs(true);
    await worker.evaluate(() => chrome.alarms.create("check-now", { when: Date.now() }));
    const port = new URL(site.url).port;
    let other: { tab: number; capture: string } | undefined;
    await expect
      .poll(
        async () =>
          (other = await pinrailWhileLoading(["browser", "open", `http://shop.test:${port}/shop.html`], env).catch(
            () => undefined,
          )),
        { timeout: 15_000 },
      )
      .toBeDefined();
    expect(other!.capture).toBe("full");
    expect(pinrailJson(["browser", "eval", "document.title", "--tab", String(other!.tab)], { env }).value).toBe("Shop");
    const refused = pinrail(["browser", "capture", "light", "--tab", String(other!.tab)], { env });
    expect(refused.code).toBe(2);
    expect(refused.stderr).toContain("Light capture needs Pinrail's access to http://shop.test");
  });
});

test("the side panel opens the session of a shared tab the person goes to, while it shows a session", async ({
  context,
  extensionId,
  site,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
  const run = Date.now();
  const first = agent(`follow-a-${run}`);
  const second = agent(`follow-b-${run}`);
  expect(pinrail(["status", "--start", "Follow the shop tab"], { env: first }).code).toBe(0);
  expect(pinrail(["status", "--start", "Follow the themes tab"], { env: second }).code).toBe(0);
  await letAgentsOpenTabs(true);
  await worker.evaluate(() => chrome.alarms.create("check-now", { when: Date.now() }));
  const open = (url: string, env: Record<string, string>) =>
    expect
      .poll(() => pinrailWhileLoading(["browser", "open", url], env).catch(() => undefined), { timeout: 15_000 })
      .toBeDefined();
  await open(`${site.url}/shop.html`, first);
  await open(`${site.url}/themes.html`, second);
  const pageAt = (path: string) => context.pages().find((p) => p.url().endsWith(path))!;
  await expect.poll(() => context.pages().filter((p) => p.url().startsWith(site.url)).length).toBe(2);

  // the panel beside the active tab, as Chrome's side panel is
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await panel.getByRole("button", { name: /Follow the shop tab/ }).click();
  const title = panel.locator("h2.session-name");
  await expect(title).toHaveText("Follow the shop tab");

  await pageAt("/themes.html").bringToFront();
  await expect(title).toHaveText("Follow the themes tab");
  await pageAt("/shop.html").bringToFront();
  await expect(title).toHaveText("Follow the shop tab");

  // a tab shared with no session leaves the panel as it is
  const unshared = await context.newPage();
  await unshared.goto(`${site.url}/themes.html?unshared`);
  await unshared.bringToFront();
  await panel.waitForTimeout(500);
  await expect(title).toHaveText("Follow the shop tab");

  // the session list stays
  await panel.bringToFront();
  await panel.getByRole("button", { name: "All sessions" }).click();
  await pageAt("/themes.html").bringToFront();
  await panel.waitForTimeout(500);
  await expect(title).toHaveCount(0);
});

test("an agent's own tab stays shared when the agent takes it to another site, and closes", async ({
  extensionId,
  site,
  worker,
}) => {
  await pair(worker, extensionId, ["sessions:read", "sessions:message", "browser:link"]);
  const env = agent(`agent-tabs-moves-${Date.now()}`);
  expect(pinrail(["status", "--start", "Compare two sites"], { env }).code).toBe(0);
  await letAgentsOpenTabs(true);
  await worker.evaluate(() => chrome.alarms.create("check-now", { when: Date.now() }));
  let opened: { tab: number } | undefined;
  await expect
    .poll(
      async () =>
        (opened = await pinrailWhileLoading(["browser", "open", `${site.url}/shop.html`], env).catch(() => undefined)),
      { timeout: 15_000 },
    )
    .toBeDefined();
  const tab = String(opened!.tab);

  await pinrailWhileLoading(["browser", "navigate", `${site.other}/themes.html`, "--tab", tab], env);
  // the agent chose the site, so nobody needs to confirm it
  await expect
    .poll(() => pinrail(["browser", "eval", "location.href", "--tab", tab], { env }).stdout)
    .toContain(`${site.other}/themes.html`);

  expect(pinrail(["browser", "close", "--tab", tab], { env }).code).toBe(0);
  await expect
    .poll(() => worker.evaluate(async (id) => (await chrome.tabs.get(id).catch(() => null)) === null, opened!.tab))
    .toBe(true);
});
