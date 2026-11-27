// Pairing a browser extension: the dialog that a browser_pairing notice
// opens, with the code, the access asked for, and the person's answer.
import { afterEach, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { BrowserPairing, Notice } from "../api/types";
import { core } from "../testing/core";
import { cleanup, render } from "../testing/render";
import { BrowserPairingAsk } from "./BrowserPairingAsk";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const pairing = (over: Partial<BrowserPairing> = {}): BrowserPairing => ({
  id: "pair_1",
  name: "Pinrail",
  browser: "Chrome on macOS",
  origin: "chrome-extension://ompeehkpcmgjbffafjikiobifcjnnffg",
  scopes: ["sessions:read", "sessions:message", "sessions:files", "browser:link", "terminals:attach"],
  code: "K7Q2MD",
  expires_at: new Date(Date.now() + 120_000).toISOString(),
  state: "pending",
  ...over,
});

let eventId = 1;
const notice = (p: BrowserPairing) =>
  core.notice({ event_id: eventId++, kind: "browser_pairing", pairing: p } as unknown as Notice);

async function asked(p = pairing()) {
  await render(<BrowserPairingAsk />);
  await vi.waitFor(() => notice(p) ?? expect(page.getByRole("dialog").query()).not.toBeNull());
}

test("shows the browser, the code and the access it asks for", async () => {
  await asked();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("heading")).toHaveTextContent("Connect Chrome on macOS to Pinrail?");
  await expect.element(page.getByTestId("pairing-code")).toHaveTextContent("K7Q2MD");
  await expect.element(dialog.getByText("Send messages to your agents")).toBeVisible();
  await expect
    .element(dialog.getByRole("checkbox", { name: "Watch and type into your agents' terminals" }))
    .toBeChecked();
});

test("Connect grants the base access and the options left ticked", async () => {
  core.answer("approvePairing", {});
  await asked();
  await userEvent.click(page.getByRole("checkbox", { name: "Watch and type into your agents' terminals" }));
  await userEvent.click(page.getByRole("button", { name: "Connect" }));
  await vi.waitFor(() => expect(page.getByRole("dialog").query()).toBeNull());
  expect(core.calls("approvePairing")).toEqual([
    ["pair_1", ["sessions:read", "sessions:message", "sessions:files", "browser:link"]],
  ]);
});

test("Deny, and Escape, refuse the pairing", async () => {
  core.answer("denyPairing", undefined);
  await asked();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(page.getByRole("dialog").query()).toBeNull());
  expect(core.calls("denyPairing")).toEqual([["pair_1"]]);
});

test("closes when the pairing ends elsewhere", async () => {
  await asked();
  notice(pairing({ state: "expired" }));
  await vi.waitFor(() => expect(page.getByRole("dialog").query()).toBeNull());
  expect(core.calls("denyPairing")).toEqual([]);
});

test("says when the answer could not be sent, and stays open", async () => {
  core.answer("approvePairing", () => Promise.reject(new Error("The core is gone.")));
  await asked();
  await userEvent.click(page.getByRole("button", { name: "Connect" }));
  await expect.element(page.getByRole("alert")).toHaveTextContent("Pinrail could not be reached.");
  await expect.element(page.getByRole("dialog")).toBeVisible();
});
