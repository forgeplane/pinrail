// A work item's side panel at component level, against the fake core:
// editing in place, the queue pill, comments, and closing.
import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { ApiError } from "../api/client";
import type { ItemDetail } from "../api/types";
import { core } from "../testing/core";
import { itemDetail } from "../testing/items";
import { cleanup, render } from "../testing/render";
import { ItemPanel } from "./ItemPanel";
import { pageRepo } from "../lib/pageRepo";

const app = vi.hoisted(() => ({ tauri: false, invoked: [] as [string, unknown][] }));
vi.mock("../api/client", async (real) => ({
  ...(await import("../testing/core")).fakeClient(await real()),
  inTauri: () => app.tauri,
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: unknown) => {
    app.invoked.push([command, args]);
  },
}));

afterEach(() => {
  cleanup();
  core.reset();
  app.tauri = false;
  app.invoked = [];
});

/** The panel of `item`, which the fake core keeps and changes as the real
 *  one would for the calls these tests make. */
async function open(item: ItemDetail) {
  let held = item;
  core.answer("item", () => held);
  core.answer("editItem", (_key: unknown, body: unknown) => {
    held = { ...held, ...(body as Partial<ItemDetail>), updated_at: new Date().toISOString() };
    return { item: held };
  });
  core.answer("queueItem", () => {
    held = { ...held, queue: 2 };
    return { items: [] };
  });
  core.answer("commentItem", {});
  const props = { onOpen: vi.fn(), onClose: vi.fn(), onChanged: vi.fn() };
  await render(<ItemPanel itemKey={item.key} items={[]} repos={[item.repo]} {...props} />, { route: "/items" });
  await expect.element(page.getByTestId("item-panel")).toMatchTextContent(item.title);
  return props;
}

const panel = () => page.getByTestId("item-panel");

test("shows the item as the list has it while its details load, then the details", async () => {
  const item = itemDetail({ title: "Fix the login", number: 7, status: "in_progress", body: "The redirect loops." });
  // the details answer when the test lets them
  let answer!: () => void;
  core.answer("item", () => new Promise((resolve) => (answer = () => resolve(item))));
  const props = { onOpen: vi.fn(), onClose: vi.fn(), onChanged: vi.fn() };
  await render(<ItemPanel itemKey={item.key} items={[item]} repos={[item.repo]} {...props} />, { route: "/items" });
  // at once, from the list: the key, the title, the status and the repository
  await expect.element(panel()).toHaveAttribute("aria-busy", "true");
  await expect.element(panel().getByRole("heading", { name: "Fix the login" })).toBeVisible();
  await expect.element(panel()).toMatchTextContent(/ACME-7.*In progress/);
  await expect.element(panel()).not.toMatchTextContent("The redirect loops.");
  // and the quick add starts on its repository already
  expect(pageRepo()).toBe(item.repo);
  // then the rest, once the details arrive
  answer();
  await expect.element(panel()).toMatchTextContent("The redirect loops.");
  await expect.element(panel()).not.toHaveAttribute("aria-busy");
});

describe("the item panel", () => {
  test("T edits the title in place, and Enter saves it", async () => {
    const { onChanged } = await open(itemDetail({ title: "Fix the login", number: 7 }));
    await userEvent.keyboard("t");
    const field = page.getByRole("textbox", { name: "Title" });
    await expect.element(field).toHaveFocus();
    await userEvent.fill(field, "Fix the login redirect");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => core.calls("editItem")).toEqual([["ACME-7", { title: "Fix the login redirect" }]]);
    await expect.element(panel()).toMatchTextContent("Fix the login redirect");
    expect(onChanged).toHaveBeenCalled();
  });

  test("Esc leaves the title unsaved, and Esc again closes the panel", async () => {
    const { onClose } = await open(itemDetail({ title: "Fix the login", number: 8 }));
    await userEvent.keyboard("t");
    await userEvent.fill(page.getByRole("textbox", { name: "Title" }), "Something else");
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("textbox", { name: "Title" })).not.toBeInTheDocument();
    expect(core.calls("editItem")).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });

  test("the queue pill queues the item and names its place", async () => {
    await open(itemDetail({ title: "Queue me", number: 9 }));
    await userEvent.click(panel().getByRole("button", { name: "Queue", exact: true }));
    await expect.poll(() => core.calls("queueItem")).toEqual([["ACME-9"]]);
    await expect.element(panel().getByRole("button", { name: "Queued · 2nd" })).toBeVisible();
  });

  test("the button beside the parent opens the parent", async () => {
    const { onOpen } = await open(itemDetail({ title: "A sub-item", number: 12, parent: "ACME-3" }));
    await userEvent.click(panel().getByRole("button", { name: "Open the parent" }));
    expect(onOpen).toHaveBeenCalledWith("ACME-3");
  });

  test("an item without a parent has no button to open one", async () => {
    await open(itemDetail({ title: "On its own", number: 13 }));
    await expect.element(panel().getByRole("button", { name: "Open the parent" })).not.toBeInTheDocument();
  });

  test("a closed item has no queue pill", async () => {
    await open(itemDetail({ title: "Done already", number: 10, status: "done" }));
    await expect.element(panel().getByRole("button", { name: /^Queue/ })).not.toBeInTheDocument();
  });

  test("a comment is posted with the comment key, and the field empties", async () => {
    await open(itemDetail({ title: "Talk about it", number: 11 }));
    const box = page.getByRole("textbox", { name: "Add a comment" });
    await userEvent.fill(box, "Looks right to me");
    await userEvent.keyboard("{ControlOrMeta>}{Enter}{/ControlOrMeta}");
    await expect.poll(() => core.calls("commentItem")).toEqual([["ACME-11", "Looks right to me", {}]]);
    await expect.element(box).toHaveValue("");
  });

  test("in the app, a comment's file opens with a click, from the list and from the text", async () => {
    app.tauri = true;
    const file = { name: "run.sh", sha256: "ab", size: 12, media_type: "text/x-sh" };
    await open(
      itemDetail({
        title: "Files on a comment",
        number: 14,
        timeline: [
          {
            type: "comment",
            id: "c1",
            body: "See [the script](attachment:run.sh).",
            author: "claude-code",
            session: null,
            created_at: "2026-11-19T09:00:00Z",
            edited_at: null,
            files: [file],
          },
        ],
      }),
    );
    const comment = page.getByTestId("item-comment");
    await userEvent.click(comment.getByRole("link", { name: "run.sh" }));
    const opened = () => app.invoked.filter(([command]) => command === "open_item_file");
    await expect.poll(opened).toEqual([["open_item_file", { key: "ACME-14", name: "run.sh" }]]);
    await userEvent.click(comment.getByRole("link", { name: "the script" }));
    await expect.poll(() => opened().length).toBe(2);
  });

  test("an item that is gone says so", async () => {
    core.answer("item", () => Promise.reject(new ApiError(404, { error: "not_found", message: "no such item" })));
    await render(
      <ItemPanel itemKey="ACME-99" items={[]} repos={[]} onOpen={vi.fn()} onClose={vi.fn()} onChanged={vi.fn()} />,
    );
    await expect.element(page.getByText("This work item is no longer here.")).toBeVisible();
  });
});
