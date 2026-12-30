// The app's shortcuts pressed in a plugin's view on Windows, where the native
// menu receives no keys: the SDK sends them up and the app runs them.
import { useRef, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { Review } from "../api/types";
import { useAppCommands } from "../components/useAppCommands";
import { core } from "../testing/core";
import { cleanup, render } from "../testing/render";
import { usePluginBridge } from "./usePluginBridge";
import sdk from "../../../../../sdk/src/pinrail-plugin.js?raw";

// before the imports, which read the platform once
vi.hoisted(() => Object.defineProperty(navigator, "platform", { value: "Win32", configurable: true }));

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const VIEW = `<!doctype html><body><p id="title">waiting</p>
<script>Object.defineProperty(navigator, "platform", { value: "Win32" });</script>
<script>${sdk.replaceAll("</script", "<\\/script")}</script>
<script>Pinrail.connect({ onInit({ review }) { document.getElementById("title").textContent = review.title; } });</script></body>`;

const review = {
  id: "r_1",
  kind: "review",
  plugin: "stand-in",
  title: "Approve the plan",
  status: "pending",
  created_at: "2026-11-19T09:00:00Z",
  payload: {},
} as unknown as Review;

function View({ runs }: { runs: Parameters<typeof useAppCommands>[0] }) {
  useAppCommands(runs);
  const frame = useRef<HTMLIFrameElement>(null);
  const [src] = useState(() => URL.createObjectURL(new Blob([VIEW], { type: "text/html" })));
  usePluginBridge({
    frame,
    reviewId: review.id,
    review,
    previous: null,
    readonly: false,
    src,
    connected: true,
    onSubmit: vi.fn(),
    settings: null,
    onSetSetting: async () => [],
    onOpen: () => {},
  });
  return <iframe ref={frame} title="view" />;
}

/** Presses a key with Ctrl in the view; whether the browser's own action was stopped. */
function press(key: string, code: string, shiftKey = false) {
  const inside = document.querySelector("iframe")!.contentDocument!;
  const event = new KeyboardEvent("keydown", { key, code, ctrlKey: true, shiftKey, bubbles: true, cancelable: true });
  inside.body.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("a plugin's view on Windows", () => {
  test("runs the app's shortcuts pressed in it", async () => {
    const session = vi.fn();
    const item = vi.fn();
    const terminal = vi.fn();
    await render(<View runs={{ "start-agent": session, "add-item": item, "previous-terminal": terminal }} />);
    await expect.element(page.frameLocator(page.getByTitle("view")).getByText("Approve the plan")).toBeVisible();

    expect(press("n", "KeyN")).toBe(true);
    await expect.poll(() => session.mock.calls.length).toBe(1);
    expect(press("C", "KeyC", true)).toBe(true);
    await expect.poll(() => item.mock.calls.length).toBe(1);
    // Shift changes the bracket's character
    expect(press("{", "BracketLeft", true)).toBe(true);
    await expect.poll(() => terminal.mock.calls.length).toBe(1);
    // copying stays with the view
    expect(press("c", "KeyC")).toBe(false);
  });
});
