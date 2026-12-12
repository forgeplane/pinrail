import { expect, test } from "@playwright/test";

test.describe("phone landing page", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the preview starts on the diff and can fit the whole app", async ({ page }) => {
    await page.goto("/");
    const frame = page.getByRole("region", { name: "Pinrail app preview" });
    await expect.poll(() => frame.evaluate((el) => el.scrollLeft)).toBeGreaterThan(400);
    await page.getByRole("button", { name: "Fit window" }).click();
    expect(await frame.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.getByRole("button", { name: "Zoom in" }).click();
    await page.getByRole("tab", { name: "Inbox" }).click();
    await expect(frame.locator('[data-page="inbox"]')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  });

  test("notes and individual decisions appear in the agent response", async ({ page }) => {
    await page.goto("/#review");
    const demo = page.locator("[data-dd]");
    const row = demo.getByRole("group", { name: "Decide #2" });
    await row.getByRole("button", { name: "Reject" }).click();
    await row.getByRole("button", { name: "Note for change 2" }).click();
    await demo.getByRole("textbox", { name: "Note on #2" }).fill("Keep this endpoint");
    const json = demo.locator("[data-dd-json]");
    await expect(json).toBeVisible();
    expect(JSON.parse(await json.innerText())).toEqual({
      decisions: [{ id: 2, action: "reject", note: "Keep this endpoint" }],
      undecided: [1, 3],
    });
    await demo.getByRole("tab", { name: "Markdown" }).click();
    await expect(demo.locator("[data-dd-md]")).toContainText("#2 rejected");
    await demo.getByRole("button", { name: "Submit decision" }).click();
    await expect(demo.locator("[data-dd-exit]")).toContainText("exit 0");
  });
});

test("tablet navigation and dark screenshot previews", async ({ page }) => {
  await page.setViewportSize({ width: 928, height: 900 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const nav = page.locator(".l-nav");
  const theme = nav.locator(".theme-toggle");
  await expect(theme).toBeVisible();
  expect((await theme.boundingBox())!.x).toBeGreaterThan(464);
  await expect(nav.getByRole("button", { name: "Menu" })).toBeVisible();

  for (const id of ["inbox", "work"]) {
    const trigger = page.locator(`#${id} .zoom`);
    await trigger.scrollIntoViewIfNeeded();
    await expect
      .poll(() => trigger.locator(".theme-dark").evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Screenshot" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator("img")).toHaveAttribute("src", (await trigger.getAttribute("data-zoom-dark"))!);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
});
