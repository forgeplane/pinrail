import fs from "node:fs";
import path from "node:path";
import { root, loadState, personToken } from "../helpers/state";
import { expect, test } from "./fixtures";

test("the extension's id is fixed by the key in its manifest", async ({ extensionId }) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "extension", "public", "manifest.json"), "utf8"));
  expect(manifest.key).toBeTruthy();
  expect(extensionId).toBe("njhbicmfpplaomkcjfhilpoalfbcgkjp");
});

test("the side panel finds the app on the port set in the options, and offers to connect", async ({
  context,
  extensionId,
  worker,
}) => {
  const { port } = loadState();
  // as installed, with no port set
  await worker.evaluate(() => chrome.storage.local.remove("port"));
  const options = await context.newPage();
  await options.goto(`chrome-extension://${extensionId}/options.html`);
  await expect(options.locator("#port")).toHaveValue("4747");
  await options.locator("#port").fill(String(port));
  await options.getByRole("button", { name: "Save" }).click();
  await expect(options.locator("#status")).toContainText(`answers on port ${port}`);

  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await expect(panel.locator("#status")).toHaveText("Not connected");
  await expect(panel.getByRole("button", { name: "Connect to Pinrail" })).toBeVisible();
});

test("the header's status and buttons do not overlap in a narrow panel", async ({ context, extensionId, worker }) => {
  await worker.evaluate((port) => chrome.storage.local.set({ port }), loadState().port);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await expect(panel.locator("#status")).toHaveText("Not connected");
  for (const width of [400, 340, 290, 220]) {
    await panel.setViewportSize({ width, height: 600 });
    if (process.env.SHOTS) await panel.screenshot({ path: `${process.env.SHOTS}/head-${width}.png` });
    // the text of the status is measured, as it can stick out of its box
    const parts = await panel.locator(".panel-head").evaluate((head) =>
      Array.from(head.children, (child) => {
        const { left, right } = child.getBoundingClientRect();
        const cut = getComputedStyle(child).overflowX !== "visible";
        return { left, right: cut ? right : Math.max(right, left + child.scrollWidth) };
      }),
    );
    for (const [i, part] of parts.entries())
      expect(part.right, `part ${i} at ${width} pixels`).toBeLessThanOrEqual(parts[i + 1]?.left ?? width);
    await expect(panel.getByRole("button", { name: "Pick", exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Record", exact: true })).toBeVisible();
  }
});

test("the side panel says when the app does not answer", async ({ context, extensionId, worker }) => {
  await worker.evaluate(() => chrome.storage.local.set({ port: 9 }));
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await expect(panel.locator("#status")).toHaveText("Offline");
  await expect(panel.getByText("Pinrail is not running on port 9.", { exact: false })).toBeVisible();
});

// The core's CORS allows only the app's window and paired extensions. A
// JSON POST needs a preflight, so it reaches the core only if Chrome
// exempts the extension's requests to its host permissions from CORS.
test("the service worker's JSON requests to the app are not held to CORS", async ({ worker }) => {
  const { url } = loadState();
  // the extension is not paired, whatever an earlier test paired
  const person = { Authorization: `Bearer ${personToken}` };
  const listed = await fetch(`${url}/api/v1/browser/extensions`, { headers: person });
  const { extensions } = (await listed.json()) as { extensions: { id: string }[] };
  for (const { id } of extensions)
    await fetch(`${url}/api/v1/browser/extensions/${id}`, { method: "DELETE", headers: person });
  const answer = await worker.evaluate(async (url) => {
    const response = await fetch(`${url}/api/v1/reviews`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    return { status: response.status, body: await response.json(), origin: location.origin };
  }, url);
  expect(answer.origin).toMatch(/^chrome-extension:\/\//);
  // the core's own refusal of an extension that is not paired, so the
  // request reached it
  expect(answer.status).toBe(403);
  expect(answer.body.error).toBe("unpaired_extension");
});

test("the extension may read every site from install, with no prompt for each", async ({ worker }) => {
  const allowed = await worker.evaluate(() =>
    chrome.permissions.contains({ origins: ["https://example.com/*", "http://shop.test/*"] }),
  );
  expect(allowed).toBe(true);
});
