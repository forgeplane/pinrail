// What a click on a link in an agent's text does.
import { afterEach, expect, test, vi } from "vitest";
import { cleanup, render } from "../testing/render";
import { MarkdownHtml } from "./MarkdownHtml";
import { PathHost } from "../lib/hosts";

const native = vi.hoisted(() => ({ revealFile: vi.fn(), openAgentLink: vi.fn() }));
vi.mock("../lib/native", async (original) => ({ ...(await original<object>()), ...native }));

afterEach(() => {
  cleanup();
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
