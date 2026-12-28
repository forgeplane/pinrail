// A message or a prompt with attached files: badges in place of the paths.
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { AttachedText } from "./AttachedText";
import { setItemPrefixes } from "../../lib/markdown";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const folder = "/data/sessions/claude-code/ses_1/files";

test("a prompt shows its files as a note's chips, opens an image in a pop-up, and has no paths", async () => {
  await render(
    <div data-testid="prompt">
      <AttachedText text={`[Image #1]What is wrong here?\n\n${folder}/shot.png\n${folder}/build.log`} />
    </div>,
  );
  // the words, the files' names and the agent's image: no path
  await expect.element(page.getByTestId("prompt")).toHaveTextContent("What is wrong here? shot.pngbuild.logImage");

  const image = page.getByRole("button", { name: "Open shot.png" });
  const src = image.element().querySelector("img")!.getAttribute("src")!;
  expect(src).toMatch(/\/api\/v1\/sessions\/claude-code\/ses_1\/files\/shot\.png$/);
  await image.click();
  const popup = page.getByRole("dialog", { name: "shot.png" });
  await expect.element(popup.getByRole("img", { name: "shot.png" })).toBeVisible();
  await popup.getByRole("button", { name: "Close" }).click();
  await expect.element(popup).not.toBeInTheDocument();

  // outside the app, a file is downloaded rather than shown in Finder
  await expect.element(page.getByRole("button", { name: "Save build.log" })).toBeVisible();
});

test("a message shows a work item as its key and a review as a pill, and a review unknown stays text", async () => {
  setItemPrefixes(["ACME"]);
  core.answer("getReview", (id: unknown) => {
    if (id === "r_01M95JC1DSDFWZSDR00000004T") return { id, kind: "review", plugin: "markdown", title: "Plan" };
    throw new Error("not found");
  });
  await render(
    <div data-testid="message">
      <AttachedText text="Do ACME-7 as r_01M95JC1DSDFWZSDR00000004T says, not r_01M95CRT8XDFWZSDR00000004H." />
    </div>,
  );
  const message = page.getByTestId("message");
  await expect.element(message.getByRole("link", { name: "ACME-7", exact: true })).toBeVisible();
  await expect.element(message.getByRole("link", { name: "Plan" })).toBeVisible();
  await expect.poll(() => message.element().textContent).toContain("not r_01M95CRT8XDFWZSDR00000004H.");
  expect(message.element().querySelectorAll("a.ref-pill")).toHaveLength(1);
});

test("a message shows as Markdown and keeps its line breaks", async () => {
  await render(
    <div data-testid="message">
      <AttachedText text={"**Approved** with one fix:\nreturn `{:error, _}`\nand add a test."} />
    </div>,
  );
  const message = page.getByTestId("message").element() as HTMLElement;
  expect(message.querySelector("strong")?.textContent).toBe("Approved");
  expect(message.querySelector("code")?.textContent).toBe("{:error, _}");
  expect(message.innerText.trim()).toBe("Approved with one fix:\nreturn {:error, _}\nand add a test.");
});

test("a pill looks its review up again when the review changes", async () => {
  const id = "r_01M95JC1DSDFWZSDR00000005V";
  const review = { id, kind: "review", plugin: "markdown", status: "pending" };
  core.answer("getReview", { ...review, title: "Old title" });
  await render(
    <div data-testid="message">
      <AttachedText text={`See ${id} now`} />
    </div>,
  );
  const message = page.getByTestId("message");
  await expect.element(message.getByRole("link", { name: "Old title" })).toBeVisible();
  core.answer("getReview", { ...review, title: "New title" });
  core.notice({ kind: "review_decided", review_id: id } as never);
  await expect.element(message.getByRole("link", { name: "New title" })).toBeVisible();
});

test("a message's picks show as pills, with the selector on hover", async () => {
  await render(
    <div data-testid="message">
      <AttachedText
        text={'Make <pinrail-pick n="1" label="figure">main > section.hero > figure.illo</pinrail-pick> smaller'}
      />
    </div>,
  );
  await expect.element(page.getByTestId("message")).toHaveTextContent("Make 1figure smaller");
  const pill = page.getByLabelText("Pick 1: figure");
  await expect.element(pill).toBeVisible();
  await pill.hover();
  await expect.element(page.getByRole("tooltip")).toHaveTextContent("main > section.hero > figure.illo");
});

test("a message from the extension shows the person's words with the picks and its screenshot, with its page on the pick", async () => {
  await render(
    <div data-testid="message">
      <AttachedText
        text={
          '<pinrail-pick n="1" label="li" tab="12" url="http://localhost:4321/">ul.l-duo-side > li:nth-of-type(1)</pinrail-pick> can you see this?\n\n' +
          "/Users/you/.local/share/pinrail/sessions/claude-code/ses_1/files/feedback-1.png"
        }
      />
    </div>,
  );
  const message = page.getByTestId("message");
  await expect.element(page.getByLabelText("Pick 1: li")).toBeVisible();
  await expect.element(message).toHaveTextContent("1li can you see this? feedback-1.png");
});
