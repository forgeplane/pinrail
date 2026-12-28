// What a click on a link in an agent's text does, and what the text shows
// for the work items and the reviews it names.
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { setItemPrefixes } from "../lib/markdown";
import { core } from "../testing/core";
import { cleanup, inAct, render } from "../testing/render";
import { MarkdownHtml } from "./MarkdownHtml";
import { PathHost } from "../lib/hosts";

const native = vi.hoisted(() => ({ revealFile: vi.fn(), openAgentLink: vi.fn() }));
vi.mock("../lib/native", async (original) => ({ ...(await original<object>()), ...native }));

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
  vi.clearAllMocks();
});

test("a link to a file on this machine shows the file in its folder", async () => {
  await render(
    <MarkdownHtml
      mode="note"
      text="See [card.png](file:///Users/me/files/card%201.png) and [docs](https://example.com)."
    />,
  );
  const file = document.querySelector<HTMLAnchorElement>("a[data-file]")!;
  expect(file.textContent).toBe("card.png");
  file.click();
  expect(native.revealFile).toHaveBeenCalledWith("/Users/me/files/card 1.png");
  expect(native.openAgentLink).not.toHaveBeenCalled();
});

test("a link to a file in a session on a server does not show a file of this machine", async () => {
  await render(
    <PathHost.Provider value="h_box">
      <MarkdownHtml mode="note" text="See [notes.md](file:///home/dev/project/notes.md)." />
    </PathHost.Provider>,
  );
  document.querySelector<HTMLAnchorElement>("a[data-file]")!.click();
  expect(native.revealFile).not.toHaveBeenCalled();
  expect(native.openAgentLink).not.toHaveBeenCalled();
});

const id = "r_01M95JC1DSDFWZSDR00000006A";

for (const mode of ["markdown", "note", "message", "inline"] as const)
  test(`a review shows as a pill and a work item as its key in the ${mode} mode`, async () => {
    setItemPrefixes(["ACME"]);
    core.answer("getReview", { id, kind: "review", plugin: "markdown", title: "Plan" });
    await render(
      <div data-testid="text">
        <MarkdownHtml mode={mode} text={`Do ACME-7 as **${id}** says`} />
      </div>,
    );
    const text = page.getByTestId("text");
    await expect.element(text.getByRole("link", { name: "Plan" })).toBeVisible();
    await expect.element(text.getByRole("link", { name: "ACME-7", exact: true })).toBeVisible();
    await expect.element(text).toHaveTextContent("Do ACME-7 as Plan says");
  });

test("the pills follow a text that changes", async () => {
  core.answer("getReview", { id, kind: "review", plugin: "markdown", title: "Plan" });
  let change = (_: string) => {};
  function Changing() {
    const [text, setText] = useState(`See ${id}`);
    change = setText;
    return <MarkdownHtml text={text} />;
  }
  await render(<Changing />);
  const pills = page.getByRole("link", { name: "Plan" });
  await expect.element(pills).toBeVisible();
  await inAct(() => change(`Now **see** ${id} and ${id}`));
  await expect.poll(() => pills.elements().length).toBe(2);
  await inAct(() => change("Nothing"));
  await expect.poll(() => page.getByRole("link").elements().length).toBe(0);
});
