import { expect, test } from "../fixtures";
import { frames } from "../helpers";

test("⌘⇧L switches the theme, and T is left to the plugins", async ({ page }) => {
  await page.goto("/#/history");
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", /^(light|dark)$/);
  const before = await html.getAttribute("data-theme");
  const other = before === "dark" ? "light" : "dark";

  // every change of theme from here
  await html.evaluate((el) => {
    const seen: (string | undefined)[] = [];
    (window as unknown as { themes: typeof seen }).themes = seen;
    new MutationObserver(() => seen.push((el as HTMLElement).dataset.theme)).observe(el, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
  });
  await page.keyboard.press("t");
  await page.keyboard.press("ControlOrMeta+Shift+L");
  await expect(html).toHaveAttribute("data-theme", other);
  await frames(page);
  expect(await page.evaluate(() => (window as unknown as { themes: string[] }).themes), "t switched the theme").toEqual(
    [other],
  );
  await page.keyboard.press("ControlOrMeta+Shift+L");
  await expect(html).toHaveAttribute("data-theme", before!);
});
