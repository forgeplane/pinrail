import { letAgentsOpenTabs } from "../helpers/agentTabs";
import { pinrail, pinrailWhileLoading } from "../helpers/pinrail";
import { beside, share } from "./sharing";
import { attribute, expect, press, test } from "./fixtures";

test("an agent acts on a shared tab", async ({ firefox, panel, site }) => {
  const page = await firefox.newPage();
  const env = await beside(page, panel, site, "form", { page: "form.html" });
  await share(page, panel, "Share read only");
  const run = (...args: string[]) => pinrailWhileLoading(["browser", ...args], env);
  /** What the page has heard since the last call. */
  const heard = () => page.evaluate(() => (window as any).eval("seen.splice(0)"));
  const value = (id: string) => page.evaluate((id) => (document.getElementById(id) as HTMLInputElement).value, id);

  expect(pinrail(["browser", "click", "#save"], { env }).stderr).toContain("actions");
  await press(panel, "Allow actions");
  await expect.poll(() => attribute(panel, '[aria-label="Allow actions"]', "aria-pressed")).toBe("true");
  expect(await heard()).toEqual([]);

  // the pointer
  expect(await run("click", "#save", "--modifiers", "Shift")).toMatchObject({ text: "Save draft", clicks: 1 });
  expect(await heard()).toEqual([
    ["save", "mouseenter"],
    ["save", "click", 1, true],
  ]);
  await run("click", "#save", "--double");
  expect((await heard()).slice(1)).toEqual([
    ["save", "click", 1, false],
    ["save", "click", 2, false],
    ["save", "dblclick"],
  ]);
  await run("click", "#save", "--button", "right");
  expect((await heard()).slice(1)).toEqual([["save", "contextmenu"]]);
  await run("hover", "#save");
  expect(await heard()).toEqual([["save", "mouseenter"]]);
  await run("click", "label");
  expect(await page.evaluate(() => (document.getElementById("gift") as HTMLInputElement).checked)).toBe(true);

  // the keyboard
  expect(await run("type", "#email", "Ada@é.com", "--clear", "--submit")).toMatchObject({ cleared: true, length: 9 });
  expect((await heard()).at(-1)).toEqual(["order", "submit", "Ada@é.com"]);
  await run("press", "Control+a", "--selector", "#email");
  await run("press", "x");
  expect(await value("email")).toBe("x");
  expect(await heard()).toEqual([
    ["email", "keydown", "Control+Control"],
    ["email", "keydown", "Control+a"],
    ["email", "keydown", "x"],
  ]);
  await run("press", "Tab");
  expect(await page.evaluate(() => document.activeElement!.id)).toBe("day");
  await run("type", "#day", "2026-03-04");
  expect(await value("day")).toBe("2026-03-04");
  await run("type", "#notes", " line\nsecond");
  expect(await value("notes")).toBe("First line\nsecond");
  await run("press", "Backspace", "--selector", "#notes");
  expect(await value("notes")).toBe("First line\nsecon");
  await run("type", "#rich", "Rich text");
  expect(await page.evaluate(() => document.getElementById("rich")!.textContent)).toBe("Rich text");

  // lists and drags
  expect((await run("select", "#plan", "Pro Plan")).selected).toEqual([{ value: "pro", label: "Pro Plan", index: 1 }]);
  await heard();
  expect(await run("drag", "#slider", "#done")).toMatchObject({ html5: false });
  expect(await heard()).toEqual([["done", "mouseup"]]);
  expect(await run("drag", "#card", "#done")).toMatchObject({ html5: true });
  expect(await heard()).toEqual([
    ["card", "dragstart"],
    ["done", "drop", "card-42"],
    ["card", "dragend"],
  ]);

  // what Firefox leaves to the person
  for (const args of [
    ["upload", "#email", __filename],
    ["dialog", "accept"],
  ])
    expect(pinrail(["browser", ...args], { env }).stderr).toContain("needs Chrome or another Chromium browser");
  page.once("dialog", (dialog) => setTimeout(() => void dialog.accept(), 8_000));
  await expect(run("click", "#remove")).rejects.toThrow("the person must answer it");
  await expect.poll(heard, { timeout: 10_000 }).toEqual([["remove", true]]);

  const left = page.waitForNavigation();
  await run("click", "#next");
  await left;
  expect(page.url()).toBe(`${site.url}/blank.html`);
});

test("an agent checks accessibility, finds sources and replays what the person did", async ({
  firefox,
  panel,
  site,
}) => {
  const page = await firefox.newPage();
  const env = await beside(page, panel, site, "checks", { page: "form.html" });
  await share(page, panel, "Share with actions");
  const run = (...args: string[]) => pinrailWhileLoading(["browser", ...args], env);

  // the form's fields have no labels
  expect(JSON.stringify(await run("a11y"))).toContain("label");
  await page.evaluate(() => {
    document.getElementById("save")!.setAttribute("data-source", "/app/src/Save.tsx:12:4");
  });
  expect(JSON.stringify(await run("source", "#save"))).toContain("/app/src/Save.tsx");
  await run("scroll", "#next");

  await press(panel, "Record what happens");
  await expect.poll(() => attribute(panel, '[aria-label^="Record what happens"]', "aria-pressed")).toBe("true");
  await page.click("#save");
  await expect
    .poll(async () => JSON.stringify(await run("replay", "--last", "1m")), { timeout: 15_000 })
    .toContain("Save draft");
});

test.describe(() => {
  test.afterEach(() => letAgentsOpenTabs(false));

  test("an agent opens a tab of its own, acts in it and closes it", async ({ firefox, panel, site }) => {
    const page = await firefox.newPage();
    const env = await beside(page, panel, site, "own tab");
    await letAgentsOpenTabs(true);
    await panel.evaluate(() => chrome.alarms.create("check-now", { when: Date.now() }));
    const open = () => pinrailWhileLoading(["browser", "open", `${site.url}/form.html`], env);
    let opened: { tab: number } | undefined;
    await expect.poll(async () => (opened = await open().catch(() => undefined)), { timeout: 15_000 }).toBeDefined();
    const tab = String(opened!.tab);
    const run = (...args: string[]) => pinrailWhileLoading(["browser", ...args, "--tab", tab], env);

    await run("type", "#email", "ada@example.com", "--clear");
    expect((await run("eval", "document.getElementById('email').value")).value).toBe("ada@example.com");
    const full = pinrail(["browser", "capture", "full", "--tab", tab], { env });
    expect(full.stderr).toContain("Full capture needs Chrome");
    await run("close");
    const left = await panel.evaluate(async () => (await chrome.tabs.query({})).map((t) => t.id));
    expect(left).not.toContain(opened!.tab);
  });
});
