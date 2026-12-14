import { expect, test } from "@playwright/test";

test("the express waits for the reader before arriving with an extra coach", async ({ page }) => {
  await page.goto("/");
  const train = page.getByRole("button", { name: "Send the train down the line" });
  await expect(train).toHaveCSS("cursor", "default");
  await train.click();
  const station = page.locator(".return-train");
  await expect(station).toHaveClass(/waiting/);
  await expect(page.locator(".departing")).toHaveCSS("transform", "matrix(1, 0, 0, 1, -870, 0)");
  await station.scrollIntoViewIfNeeded();
  await expect(station).toHaveClass(/arriving/);
  await expect(page.locator(".extra-coach")).toBeVisible();
  await expect(page.locator(".panorama")).not.toHaveClass(/running/);
});

test("the ghost train appears once after one minute on the 404 page", async ({ page }) => {
  await page.goto("/404.html");
  const ghost = page.locator(".phantom");
  await expect(ghost).toHaveCSS("animation-delay", "60s");
  await expect(ghost).toHaveCSS("opacity", "0");
  await ghost.evaluate((el) => {
    const animation = el.getAnimations()[0];
    animation.pause();
    animation.currentTime = 64000;
  });
  await expect(ghost).toHaveCSS("opacity", "0.8");
  await ghost.evaluate((el) => el.getAnimations()[0].finish());
  await expect(ghost).toHaveCSS("opacity", "0");
});

test("choochoo runs one agent train outside text fields", async ({ page }) => {
  await page.goto("/blog/");
  const train = page.locator(".agent-express");
  await page.evaluate(() => document.body.appendChild(document.createElement("input")).focus());
  await page.keyboard.type("choochoo");
  await expect(train).toHaveCount(0);
  await page.keyboard.press("Tab");
  await page.keyboard.type("choochoochoochoo");
  await expect(train).toBeVisible();
  await expect(train.locator("image")).toHaveCount(6);
  await train.evaluate((el) => el.getAnimations()[0].finish());
  await expect(train).toHaveCount(0);
});

test("the mobile train works without motion", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  await page.getByRole("button", { name: "Send the train down the line" }).click();
  await expect(page.locator(".extra-coach")).toBeVisible();
  await expect(page.locator(".departing")).toHaveCSS("animation-name", "none");
});
