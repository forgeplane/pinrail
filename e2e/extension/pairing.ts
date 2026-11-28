// Pairing the extension in a test, as the person would: the side panel asks,
// and the app approves the pairing that shows the panel's code.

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
  await expect(panel.locator("#status")).toContainText("Connected to Pinrail");
  return panel;
}
