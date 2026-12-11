// Pairing the extension in a test, as the person would: the side panel asks,
// and the app approves the pairing that shows the panel's code.

import { createHash, randomBytes } from "node:crypto";
import type { BrowserContext, Page, Worker } from "@playwright/test";
import { loadState, personToken } from "../helpers/state";
import { expect } from "./fixtures";

const person = { Authorization: `Bearer ${personToken}`, "Content-Type": "application/json" };

/** The id of the waiting pairing that shows `code`, from the core's event
 *  stream, as the app's window learns it. */
export async function pairingWithCode(url: string, code: string): Promise<string | undefined> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 1500);
  let text = "";
  try {
    const response = await fetch(`${url}/api/v1/events?after=0`, { signal: stop.signal });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    // the stream never ends: the timer stops it
  } finally {
    clearTimeout(timer);
  }
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const notice = JSON.parse(line.slice(5)) as { kind: string; pairing?: { id: string; code: string; state: string } };
    if (notice.kind === "browser_pairing" && notice.pairing?.code === code && notice.pairing.state === "pending")
      return notice.pairing.id;
  }
  return undefined;
}

/** Opens the side panel at a side panel's width and pairs it, granting
 *  `scopes`; answers the panel once it shows the sessions. */
export async function pairedPanel(
  context: BrowserContext,
  worker: Worker,
  extensionId: string,
  scopes: string[],
  prepare?: (panel: Page) => Promise<void>,
): Promise<Page> {
  const { url, port } = loadState();
  await worker.evaluate((port) => chrome.storage.local.set({ port }), port);
  const panel = await context.newPage();
  await panel.setViewportSize({ width: 400, height: 720 });
  await prepare?.(panel);
  await panel.goto(`chrome-extension://${extensionId}/panel.html`);
  await panel.getByRole("button", { name: "Connect to Pinrail" }).click();
  const code = (await panel.getByTestId("pairing-code").textContent())!.trim();
  let id: string | undefined;
  await expect.poll(async () => (id = await pairingWithCode(url, code))).toBeTruthy();
  const approved = await fetch(`${url}/api/v1/browser/pairings/${id}/approve`, {
    method: "POST",
    headers: person,
    body: JSON.stringify({ scopes }),
  });
  expect(approved.status, await approved.text()).toBeLessThan(300);
  await expect(panel.locator("#status")).toHaveAttribute("title", /^Connected to Pinrail /);
  return panel;
}

/**
 * Pairs the extension with the test's server without its side panel: the
 * request an extension makes, the person's approval, and the token saved
 * where the extension keeps it.
 */
export async function pair(worker: Worker, extensionId: string, scopes: string[]): Promise<string> {
  const { url, port } = loadState();
  const origin = `chrome-extension://${extensionId}`;
  const secret = randomBytes(32).toString("hex");
  const asked = await fetch(`${url}/api/v1/browser/pairings`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({
      name: "Pinrail",
      browser: "Chromium",
      scopes,
      secret_digest: createHash("sha256").update(secret).digest("hex"),
    }),
  });
  if (asked.status !== 201) throw new Error(`the pairing was refused: ${await asked.text()}`);
  const { id } = (await asked.json()) as { id: string };
  const approved = await fetch(`${url}/api/v1/browser/pairings/${id}/approve`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${personToken}` },
    body: JSON.stringify({ scopes }),
  });
  if (!approved.ok) throw new Error(`the pairing was not approved: ${await approved.text()}`);
  const waited = await fetch(`${url}/api/v1/browser/pairings/${id}/wait?timeout=5`, {
    headers: { Authorization: `Bearer ${secret}`, Origin: origin },
  });
  const { token } = (await waited.json()) as { token: string };
  await worker.evaluate(({ port, token }) => chrome.storage.local.set({ port, token }), { port, token });
  return token;
}

/** Shares the tab beside the panel read only, from the Share button's menu. */
export async function shareReadOnly(panel: import("@playwright/test").Page) {
  await panel.getByRole("button", { name: "More ways to share" }).click();
  await panel.getByRole("menuitemradio", { name: /^Share read only/ }).click();
}
