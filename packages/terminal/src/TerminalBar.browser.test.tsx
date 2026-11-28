// The bar below a session's terminal: a dot in the tone of the terminal's
// state, what that state is, its size and the key to the summary.
import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { TerminalBar } from "./HostedTerminal";
import type { TerminalState } from "./terminalPool";

let root: Root | undefined;

async function render(ui: ReactNode) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await act(async () => root!.render(ui));
}

afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
});

const state = (over: Partial<TerminalState>) =>
  ({
    stream: "open",
    role: "observer",
    pty: { cols: 97, rows: 36 },
    fit: { cols: 97, rows: 36 },
    ...over,
  }) as TerminalState;

test.each([
  ["viewing", state({}), "Viewing · click or type to take control", "is-idle"],
  ["typing", state({ role: "controller" }), "You are typing", "is-ok"],
  ["reconnecting", state({ stream: "reconnecting" }), "Reconnecting to the terminal…", "is-waiting"],
  ["disconnected", state({ stream: "closed" }), "Disconnected from the terminal.", "is-danger"],
])("while %s, the dot and the text say so", async (_, given, text, tone) => {
  await render(<TerminalBar state={given} failed={null} />);
  const status = page.getByRole("status");
  await expect.element(status).toHaveTextContent(text);
  expect(status.element().querySelector(".terminal-dot")?.classList.contains(tone)).toBe(true);
});

test("keeps the size, and shows the page's keys as key caps", async () => {
  await render(<TerminalBar state={state({})} failed={null} hints={[{ keys: ["Ctrl", "`"], label: "Summary" }]} />);
  await expect.element(page.getByText("97 × 36")).toBeVisible();
  await expect.element(page.getByText("Ctrl+`", { exact: true })).toHaveClass("key-cap");
});
