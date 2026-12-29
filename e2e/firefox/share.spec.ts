import type { Page } from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";
import { pinrail, pinrailJson, pinrailWhileLoading } from "../helpers/pinrail";
import { scratch } from "../helpers/scratch";
import { attribute, expect, openPanel, press, test, text } from "./fixtures";

type Site = { url: string; other: string };

/** Opens a test page, the shop's unless `page` names another, and the panel beside it at the session of a new agent. */
async function beside(page: Page, panel: Page, site: Site, name: string, { page: file = "shop.html" } = {}) {
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: `firefox-${name}-${Date.now()}` };
  expect(pinrail(["status", "--start", `Fix the ${name} checkout`], { env }).code).toBe(0);
  await page.goto(`${site.url}/${file}`);
  // the panel is a page of its own here, so it is told which tab it is beside
  const tab = await panel.evaluate(
    async (url) => (await chrome.tabs.query({})).find((tab) => tab.url === url)?.id,
    page.url(),
  );
  await openPanel(panel, tab);
  await press(panel, `Fix the ${name} checkout`);
  return env;
}

/** Shares the page from the panel, reloading it. */
async function share(page: Page, panel: Page, how: string) {
  await press(panel, "More ways to share");
  await press(panel, how);
  const reloaded = page.waitForNavigation();
  await press(panel, "Share and reload");
  await expect.poll(() => text(panel, '[aria-label="Shared tab"]')).toContain("shared");
  await reloaded;
}

test("an agent reads the console and the network of a shared tab", async ({ firefox, panel, site }) => {
  const page = await firefox.newPage();
  const env = await beside(page, panel, site, "read");
  await share(page, panel, "Share read only");
  // full capture needs the debugger, which Firefox does not have
  expect(await attribute(panel, '[aria-label="Full capture"]', "title")).toBeNull();
  expect(await attribute(panel, '[aria-label="Allow actions"]', "aria-pressed")).toBe("false");

  await expect
    .poll(() => pinrailJson(["browser", "console", "--level", "error"], { env }).entries.map((e: any) => e.text))
    .toEqual(["price is missing for Pencil"]);
  const logged = pinrailJson(["browser", "console", "--grep", "shop loaded"], { env }).entries.at(-1);
  expect(logged).toMatchObject({ text: "shop loaded {items: 2, coupon: null}", url: page.url() });
  expect(logged.line).toBeGreaterThan(1);

  // the page has no icon, which Firefox asks for as a request of the page
  const failed = pinrailJson(["browser", "network", "--failed", "--grep", "prices"], { env }).requests;
  expect(failed).toHaveLength(1);
  expect(failed[0]).toMatchObject({ method: "GET", url: `${site.url}/prices.json`, status: 404, type: "fetch" });
  const request = pinrailJson(["browser", "request", failed[0].id, "--headers"], { env });
  expect(request.request_headers.Authorization).toBe("[redacted]");

  const cursor = pinrailJson(["browser", "console"], { env }).cursor;
  await page.click(".checkout");
  const waited = pinrailJson(["browser", "console", "--wait-for", "total is not", "--since", cursor], { env });
  expect(waited.entries[0]).toMatchObject({ kind: "exception", level: "error" });
  expect(waited.entries[0].stack[0].url).toBe(page.url());

  const dom = pinrailJson(["browser", "dom", ".cart"], { env });
  expect(JSON.stringify(dom)).toContain("Check out");
  const storage = pinrail(["browser", "storage"], { env });
  expect(storage.code, storage.stderr).toBe(0);
  const shot = pinrailJson(["browser", "screenshot", "--out", path.join(scratch("pinrail-shot-"), "shop.png")], {
    env,
  });
  expect(shot.width).toBeGreaterThan(100);

  await press(panel, "Stop sharing");
  await expect.poll(() => pinrailJson(["browser", "tabs"], { env }).tabs).toEqual([]);
});

test("an agent runs JavaScript in a shared tab, and opens pages in it", async ({ firefox, panel, site }) => {
  const page = await firefox.newPage();
  const env = await beside(page, panel, site, "act");
  await share(page, panel, "Share with actions");
  expect(pinrailJson(["browser", "eval", "document.title"], { env }).value).toBe("Shop");
  expect(pinrailJson(["browser", "eval", "missing.price"], { env }).threw).toContain("ReferenceError: missing");

  // a page whose policy forbids eval
  const opened = await pinrailWhileLoading(["browser", "navigate", `${site.url}/policy.html`], env);
  expect(opened.loaded).toBe(true);
  const value = pinrailJson(["browser", "eval", "[document.title, shop.items.length]"], { env });
  expect(value).toMatchObject({ value: ["Policy", 2] });
  expect(pinrailJson(["browser", "eval", "missing.price"], { env }).threw).toContain("ReferenceError: missing");

  // what only the debugger can do says so
  const refused = pinrail(["browser", "throttle", "--cpu", "4"], { env });
  expect(refused.code).not.toBe(0);
  expect(refused.stderr).toContain("needs Chrome or another Chromium browser");
});

test("screenshots show an element, the whole page and a tab in the background", async ({ firefox, panel, site }) => {
  const page = await firefox.newPage();
  const env = await beside(page, panel, site, "picture", { page: "shots.html" });
  await share(page, panel, "Share read only");
  await page.evaluate(() => scrollTo(0, 500));

  /** The colours down the left edge of a screenshot, every ten CSS pixels, each run of one with its length. */
  const column = async (args: string[]) => {
    const file = path.join(scratch("pinrail-shot-"), "shot.png");
    const shot = await pinrailWhileLoading(["browser", "screenshot", ...args, "--out", file], env);
    const url = `data:image/png;base64,${fs.readFileSync(file, "base64")}`;
    const colors = await page.evaluate(
      async (url, height) => {
        const image = new Image();
        image.src = url;
        await image.decode();
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [1, image.height];
        const drawn = canvas.getContext("2d")!;
        drawn.drawImage(image, 0, 0);
        const { data } = drawn.getImageData(0, 0, 1, image.height);
        return Array.from({ length: Math.floor(height / 10) }, (_, i) => {
          const at = Math.floor(((i * 10 + 5) / height) * image.height) * 4;
          return `${data[at]},${data[at + 1]},${data[at + 2]}`;
        });
      },
      url,
      shot.height as number,
    );
    const runs: [string, number][] = [];
    for (const color of colors) {
      if (runs.at(-1)?.[0] === color) runs.at(-1)![1]++;
      else runs.push([color, 1]);
    }
    return runs;
  };

  // an image below the fold, which loads late, and an element taller than the screen, without the header
  expect(await column(["#picture"])).toEqual([
    ["0,128,0", 20],
    ["255,0,0", 20],
  ]);
  const rows = await column(["#rows"]);
  expect(rows).toHaveLength(12);
  expect(rows.every(([, length]) => length === 15)).toBe(true);
  // another tab comes to the front
  const front = await firefox.newPage();
  await front.bringToFront();
  expect(await column(["#rows"])).toEqual(rows);

  // the header shows once, at the top, and the page is scrolled back after
  await page.evaluate(() => scrollTo(0, 500));
  const whole = await column(["--full-page"]);
  expect(whole[0]).toEqual(["0,0,0", 6]);
  expect(whole.filter(([color]) => color === "0,0,0")).toHaveLength(1);
  expect(await page.evaluate(() => scrollY)).toBe(500);
  expect(await page.evaluate(() => document.querySelectorAll("[data-pinrail-hidden]").length)).toBe(0);
});

test("styles show what applies to an element, and the rules in the order they win", async ({
  firefox,
  panel,
  site,
}) => {
  const page = await firefox.newPage();
  const file = `styles.html?other=${encodeURIComponent(site.other)}`;
  const env = await beside(page, panel, site, "styles", { page: file });
  await share(page, panel, "Share read only");
  const styles = await pinrailWhileLoading(["browser", "styles", "#banner"], env);
  expect(styles.computed).toEqual({
    "--brand": "#f97316",
    "background-color": "rgb(249, 115, 22)",
    "border-radius": "10px",
    color: "rgb(0, 0, 255)",
    display: "flex",
    gap: "12px",
    "letter-spacing": "1px",
    margin: "0px 2px",
    opacity: "0.5",
    padding: "14px 18px",
  });
  expect(styles.inline).toEqual({ margin: "0px 2px" });
  const source = "/app/src/styles.css";
  expect(styles.rules).toEqual([
    // a later layer wins over an id in an earlier one, and what is in no layer over both
    { selector: "#banner.banner", source, properties: { color: "rgb(255, 0, 0)" } },
    { selector: ".banner", source, properties: { color: "rgb(0, 0, 255)" } },
    { selector: ".banner", source: `${site.other}/styles.css`, properties: { "letter-spacing": "1px" } },
    {
      selector: ".banner",
      source,
      properties: { display: "flex", gap: "4px", padding: "14px 18px", background: "var(--brand)" },
    },
    { selector: ".banner", source, properties: { opacity: "0.5" } },
    { selector: "& .banner", source, properties: { "border-radius": "10px" } },
    { selector: "#banner", source, properties: { gap: "12px" } },
  ]);
  expect(styles.inherited).toEqual([
    { selector: ":root", source, properties: { "--brand": "#1f9d55" } },
    { selector: ".theme-scope", source, properties: { "--brand": "#f97316" } },
  ]);
  const one = await pinrailWhileLoading(["browser", "styles", "#banner", "--property", "gap"], env);
  expect(one.computed).toEqual({ gap: "12px" });
  expect(pinrail(["browser", "styles", ".missing"], { env }).stderr).toContain("No element matches .missing.");
});
