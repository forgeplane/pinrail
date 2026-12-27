import { expect, test, type Locator } from "@playwright/test";

// How many lines an inline element takes: one box per line it is laid on.
const lines = (code: Locator) => code.evaluate((el) => el.getClientRects().length);

test.describe("code in a docs table, at a phone's width", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("a name stays on one line", async ({ page }) => {
    await page.goto("/docs/plugins/more/");
    const name = page.locator("td code", { hasText: /^visual-diff$/ });
    await expect(name).toBeVisible();
    expect(await lines(name)).toBe(1);
  });

  test("a command still wraps at its spaces", async ({ page }) => {
    await page.goto("/docs/agents/cli/");
    const command = page.locator("td code", { hasText: /^pinrail plugins new <name>/ });
    await expect(command).toBeVisible();
    expect(await lines(command)).toBeGreaterThan(1);
  });
});

test.describe("the changelog", () => {
  test("lists each release with its date, and links to it", async ({ page }) => {
    await page.goto("/docs/changelog/");
    const release = page.locator(".pr-release", { has: page.locator('[id="0-7-0"]') });
    await expect(release.locator("time")).toHaveText("December 8, 2026");
    await expect(page.locator("starlight-toc a", { hasText: /^0\.7\.0$/ })).toHaveAttribute("href", "#0-7-0");
    await expect(page.locator(".pr-release", { hasText: "Unreleased" })).toHaveCount(0);
  });

  test("shows the highlights and what was added, and unfolds the rest on a click", async ({ page }) => {
    await page.goto("/docs/changelog/");
    const release = page.locator(".pr-release", { has: page.locator('[id="0-7-0"]') });
    await expect(release.locator(".pr-release-highlights li").first()).toBeVisible();
    await expect(release.locator('.pr-release-group:has([id="0-7-0-added"]) li').first()).toBeVisible();
    for (const kind of ["fixed", "security"]) {
      const group = release.locator(`details:has([id="0-7-0-${kind}"])`);
      await expect(group.locator("li").first()).toBeHidden();
      await group.locator("summary").click();
      await expect(group.locator("li").first()).toBeVisible();
    }
  });

  test("copies the link to a release from its version", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.goto("/docs/changelog/");
    await page.locator('[id="0-8-1"] a').click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/docs\/changelog\/#0-8-1$/);
  });
});
