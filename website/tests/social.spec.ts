import sharp from "sharp";
import { expect, test } from "@playwright/test";

const previews = {
  "/": "/social/home.png",
  "/browser/": "/social/browser.png",
  "/sessions/": "/social/sessions.png",
  "/work-items/": "/social/work-items.png",
  "/reviews/": "/social/reviews.png",
  "/plugins/image/": "/social/plugins.png",
  "/download/": "/social/download.png",
  "/docs/": "/social/docs.png",
  "/blog/": "/social/blog.png",
  "/blog/work-items/": "/blog/work-items/og.png",
  "/blog/review-the-architecture-first/": "/blog/review-the-architecture-first/og.png",
};

test.use({ javaScriptEnabled: false });

for (const [path, image] of Object.entries(previews)) {
  test(`link preview for ${path}`, async ({ page, request }) => {
    await page.goto(path, { waitUntil: "domcontentloaded" });
    const url = "https://pinrail.dev" + image;
    await expect(page.locator('meta[property="og:image"]')).toHaveAttribute("content", url);
    await expect(page.locator('meta[name="twitter:image"]')).toHaveAttribute("content", url);
    await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute("content", "summary_large_image");
    const alt = await page.locator('meta[property="og:image:alt"]').getAttribute("content");
    expect(alt).toBeTruthy();
    await expect(page.locator('meta[name="twitter:image:alt"]')).toHaveAttribute("content", alt!);

    const response = await request.get(image);
    expect(response.headers()["content-type"]).toBe("image/png");
    const png = await response.body();
    expect(await sharp(png).metadata()).toMatchObject({ format: "png", width: 1200, height: 630 });
  });
}

test("blog cards have distinct screenshots above the same footer", async ({ request }) => {
  const regions = async (slug: string) => {
    const png = await (await request.get(`/blog/${slug}/og.png`)).body();
    const crop = (top: number, height: number, left = 0, width = 1200) =>
      sharp(png).extract({ top, left, width, height }).raw().toBuffer();
    return { screenshot: await crop(240, 150, 640, 450), footer: await crop(550, 36, 74, 1050) };
  };
  const first = await regions("work-items");
  const second = await regions("review-the-architecture-first");
  expect(first.screenshot.equals(second.screenshot)).toBe(false);
  expect(first.footer.equals(second.footer)).toBe(true);
});
