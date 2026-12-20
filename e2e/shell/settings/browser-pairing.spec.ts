import crypto from "node:crypto";
import { expect, test } from "../fixtures";
import { core, settingsDialog, settingsSection } from "../helpers";

const origin = "chrome-extension://njhbicmfpplaomkcjfhilpoalfbcgkjp";
const shots = process.env.PAIRING_SHOTS;

test("a browser extension pairs once the person approves it in the app", async ({ page, playwright }) => {
  // the extension's own requests: its origin, and no person token
  const extension = await playwright.request.newContext({ extraHTTPHeaders: { Origin: origin } });
  const secret = crypto.randomBytes(32).toString("hex");
  await page.goto("/#/");

  const asked = await extension.post(`${core}/api/v1/browser/pairings`, {
    data: {
      name: "Pinrail",
      browser: "Chrome on macOS",
      scopes: ["sessions:read", "sessions:message", "sessions:files", "browser:link", "terminals:attach"],
      secret_digest: crypto.createHash("sha256").update(secret).digest("hex"),
    },
  });
  expect(asked.status(), await asked.text()).toBe(201);
  const { id, code } = (await asked.json()) as { id: string; code: string };

  const dialog = page.getByRole("dialog", { name: "Connect Chrome on macOS to Pinrail?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("pairing-code")).toHaveText(code);
  if (shots) await page.screenshot({ path: `${shots}/pairing-dialog.png` });
  await dialog.getByRole("button", { name: "Connect" }).click();
  await expect(dialog).toBeHidden();

  const waited = await extension.get(`${core}/api/v1/browser/pairings/${id}/wait`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  expect(waited.status(), await waited.text()).toBe(200);
  const { token, extension: paired } = (await waited.json()) as { token: string; extension: { scopes: string[] } };
  expect(token).toBeTruthy();
  expect(paired.scopes).toContain("terminals:attach");

  await page.keyboard.press("ControlOrMeta+,");
  await settingsSection(page, "Browser").click();
  const row = settingsDialog(page).locator(".browser-connection", { hasText: "Chrome on macOS" });
  await expect(row).toBeVisible();
  await row.getByRole("button", { name: /Chrome on macOS/ }).click();
  await expect(row.getByText("Watch and type into your agents' terminals")).toBeVisible();
  if (shots) await settingsDialog(page).screenshot({ path: `${shots}/settings-browser.png` });

  // removing the browser stops its token
  await row.getByRole("button", { name: "Remove" }).click();
  await expect(settingsDialog(page).getByText("No browser is connected")).toBeVisible();
  const refused = await extension.post(`${core}/api/v1/sessions/claude-code/ses_x/messages`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { text: "hello" },
  });
  expect(refused.status()).toBe(403);
  await extension.dispose();
});
