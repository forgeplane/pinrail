// @vitest-environment jsdom
// An agent's Markdown in the side panel, and what a click on its links does.
import { renderAs, setItemPrefixes } from "@pinrail/markdown";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { followMarkdownLink } from "../src/panel/markdown";

const tabs = { create: vi.fn(), query: vi.fn(async () => [{ id: 7 }]), update: vi.fn() };

beforeEach(() => vi.stubGlobal("chrome", { tabs }));
afterEach(() => {
  setItemPrefixes([]);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function rendered(text: string) {
  const box = document.createElement("div");
  box.innerHTML = renderAs("note", text, 0);
  return box;
}

const click = (link: Element) => followMarkdownLink(link as HTMLElement, { preventDefault() {} });

test("a reply shows a diff block, and highlights code", () => {
  const box = rendered("```diff\n--- a/x.rs\n+++ b/x.rs\n@@ -1 +1 @@\n-a\n+b\n```\n\n```rust\nfn main() {}\n```");
  expect(box.querySelector(".md-diff-path")?.textContent).toBe("x.rs");
  expect(box.querySelector(".hljs-keyword")?.textContent).toBe("fn");
});

test("a review's id opens the review in the app, and a web link a new tab", async () => {
  const box = rendered("See r_01M9E51WKMKPG5Y78000000007 and [docs](https://example.com/docs).");
  click(box.querySelector("a[data-review]")!);
  await vi.waitFor(() =>
    expect(tabs.update).toHaveBeenCalledWith(7, { url: "pinrail://reviews/r_01M9E51WKMKPG5Y78000000007" }),
  );
  click(box.querySelector('a[href^="https:"]')!);
  expect(tabs.create).toHaveBeenCalledWith({ url: "https://example.com/docs" });
});

test("a work item's key opens the item in the app", async () => {
  setItemPrefixes(["PIN"]);
  const box = rendered("Depends on PIN-42 and `PIN-43`.");
  const links = [...box.querySelectorAll("a[data-item]")];
  expect(links.map((el) => el.textContent)).toEqual(["PIN-42", "PIN-43"]);
  click(links[0]);
  await vi.waitFor(() => expect(tabs.update).toHaveBeenCalledWith(7, { url: "pinrail://items/PIN-42" }));
  click(links[1]);
  await vi.waitFor(() => expect(tabs.update).toHaveBeenCalledWith(7, { url: "pinrail://items/PIN-43" }));
});

test("a link to a file on this machine shows its name and opens nothing", () => {
  const box = rendered("[card.png](file:///Users/me/files/card.png)");
  const link = box.querySelector("a[data-file]")!;
  expect(link.textContent).toBe("card.png");
  click(link);
  expect(tabs.create).not.toHaveBeenCalled();
  expect(tabs.update).not.toHaveBeenCalled();
});
