import { expect, test } from "@playwright/test";

const storeUrl = "https://chromewebstore.google.com/detail/pinrail/njhbicmfpplaomkcjfhilpoalfbcgkjp";

test("the /browser/ page renders all sections, videos, frameworks and chapters", async ({ page }) => {
  await page.goto("/browser/");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Your coding agent.");
  await expect(page.locator('.l-nav nav a[aria-current="page"]')).toHaveText("Browser");
  await expect(page.locator(`a[href="${storeUrl}"]`).first()).toBeVisible();

  // Hero master video + 3 chapter buttons + 3 section showcase clips
  await expect(page.locator("[data-browser-clip] video")).toHaveCount(4);
  const chapters = page.locator(".b-chapters button[data-jump]");
  await expect(chapters).toHaveCount(3);

  const frameworks = page.locator("#frameworks ul:not([aria-hidden])");
  await expect(frameworks.locator("li svg")).toHaveCount(12);
  await expect(frameworks).toHaveCSS("animation-name", "l-marquee");
  await page.getByRole("button", { name: "Show all", exact: true }).click();
  await expect(frameworks).toHaveCSS("animation-name", "none");
  await expect(frameworks).toHaveCSS("flex-wrap", "wrap");
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(frameworks).toHaveCSS("animation-name", "l-marquee");

  // Every video serves its MP4 and poster from media.pinrail.dev
  for (const video of await page.locator("[data-browser-clip] video").all()) {
    const poster = await video.getAttribute("poster");
    expect(poster).toMatch(/^https:\/\/media\.pinrail\.dev\/browser-.*-poster-v1\.jpg$/);
    const src = await video.locator("source").getAttribute("src");
    expect(src).toMatch(/^https:\/\/media\.pinrail\.dev\/browser-.*-v1\.mp4$/);
  }
});

test("a small clip on the /browser/ page opens large, and closes with Escape", async ({ page }) => {
  await page.goto("/browser/");
  const clip = page.locator('[data-browser-clip][data-mode="loop"]').first();
  await clip.scrollIntoViewIfNeeded();
  const src = await clip.locator("source").getAttribute("src");
  await clip.getByRole("button", { name: /^Enlarge: / }).click();
  const dialog = page.getByRole("dialog", { name: "Video" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("video")).toHaveAttribute("src", src!);
  await expect(dialog.locator("video")).toHaveAttribute("controls", "");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("the /browser/ page fits a phone without horizontal overflow", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/browser/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("#frameworks li:visible")).toHaveCount(12);
  await expect(page.locator("#frameworks ul").first()).toHaveCSS("animation-name", "none");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("the homepage showcases the browser extension and links to /browser/", async ({ page }) => {
  await page.goto("/");
  const band = page.locator("#browser");
  await expect(band.getByRole("heading", { level: 2 })).toContainText("live inside Chrome");
  await expect(band.locator('a[href="/browser/"]')).toBeVisible();
  await expect(band.locator(`a[href="${storeUrl}"]`)).toBeVisible();
});

test("the Browser extension docs section renders all six pages, videos, screenshots and redirect", async ({ page }) => {
  // Old single-page URL redirects cleanly to the new section overview
  await page.goto("/docs/using/browser-extension/");
  await expect(page).toHaveURL(/\/docs\/browser\/$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("The browser extension");

  // Sidebar displays the dedicated Browser extension group with all 6 pages
  const sidebar = page.locator(".sidebar-content ul.top-level");
  await expect(sidebar.getByText("Browser extension", { exact: true })).toBeVisible();
  for (const href of [
    "/docs/browser/",
    "/docs/browser/picking/",
    "/docs/browser/recording/",
    "/docs/browser/inspecting/",
    "/docs/browser/automation/",
    "/docs/browser/security/",
  ]) {
    await expect(sidebar.locator(`a[href="${href}"]`)).toBeVisible();
  }

  // Visit each page and verify headings, embedded videos and loaded screenshots
  const pages = [
    { path: "/docs/browser/", h1: "The browser extension", videos: 1, shots: 4 },
    { path: "/docs/browser/picking/", h1: "Pick elements & check changes", videos: 1, shots: 3 },
    { path: "/docs/browser/recording/", h1: "Record & replay", videos: 1, shots: 1 },
    { path: "/docs/browser/inspecting/", h1: "Share tabs & inspect pages", videos: 0, shots: 1 },
    { path: "/docs/browser/automation/", h1: "Automate & open tabs", videos: 1, shots: 3 },
    { path: "/docs/browser/security/", h1: "Permissions & privacy", videos: 0, shots: 1 },
  ];
  for (const p of pages) {
    await page.goto(p.path);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(p.h1);
    await expect(page.locator("[data-video]")).toHaveCount(p.videos);
    await expect(page.locator(".pr-shot-open")).toHaveCount(p.shots);
    for (const img of await page.locator(".pr-shot-open img:visible").all()) {
      await img.scrollIntoViewIfNeeded();
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    }
  }
});
