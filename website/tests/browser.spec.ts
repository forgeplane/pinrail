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
