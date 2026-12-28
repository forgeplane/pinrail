// The message box under a session's thread, against the fake core: files
// pasted, dropped and removed, and sent as paths after the text.
import { afterEach, expect, test, vi } from "vitest";
import { textOf } from "../PillField";
import { setItemPrefixes } from "../../lib/markdown";
import { quotePath } from "../../lib/shell";
import { page, userEvent } from "vitest/browser";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { Toasts } from "../Toasts";
import { MessageComposer } from "./composers";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));
// paths quoted as on macOS and Linux, whichever system runs the test
vi.mock("../../lib/platform", () => ({ onWindows: false }));

afterEach(() => {
  cleanup();
  core.reset();
  sessionStorage.clear();
});

const session = { agent: "claude-code", id: "ses_1" };

/** The box, against a core that saves each file in the session's folder. */
async function open(sent: string[] = []) {
  core.answer("items", { items: [] });
  core.answer("sessions", { sessions: [], total: 0, facets: { repos: [], unassigned: false } });
  core.answer("saveSessionFile", (_agent: unknown, _id: unknown, file: unknown) => {
    const name = (file as File).name;
    return { name, path: `/data/sessions/claude-code/ses_1/files/${name}` };
  });
  core.answer("sendMessage", { id: 1 });
  await render(
    <>
      <MessageComposer session={session} repo={null} typed sent={sent} onSent={() => {}} />
      <Toasts />
    </>,
  );
}

const box = () => page.getByRole("textbox", { name: "Message to the agent" });
const chip = (name: string) =>
  page.getByRole("list", { name: "Attached files" }).getByRole("listitem").filter({ hasText: name });

/** A one-pixel PNG, as a screenshot pasted from the clipboard. */
async function screenshot(): Promise<File> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const blob = await new Promise<Blob>((done) => canvas.toBlob((b) => done(b!), "image/png"));
  return new File([blob], "screen shot.png", { type: "image/png" });
}

test("a pasted image and a dropped file show as chips and go after the text as paths", async () => {
  await open();
  const field = box().element();

  const pasted = new DataTransfer();
  pasted.items.add(await screenshot());
  field.dispatchEvent(new ClipboardEvent("paste", { clipboardData: pasted, bubbles: true, cancelable: true }));
  await expect.element(chip("screen shot.png")).toBeVisible();
  // an image shows its picture
  expect(chip("screen shot.png").element().querySelector("img")).not.toBeNull();

  const dropped = new DataTransfer();
  dropped.items.add(new File(["# Notes"], "notes.md", { type: "text/markdown" }));
  field.dispatchEvent(new DragEvent("drop", { dataTransfer: dropped, bubbles: true, cancelable: true }));
  await expect.element(chip("notes.md")).toBeVisible();
  expect(core.calls("saveSessionFile").map(([agent, id]) => [agent, id])).toEqual([
    ["claude-code", "ses_1"],
    ["claude-code", "ses_1"],
  ]);

  await page.getByRole("button", { name: "Remove notes.md" }).click();
  await expect.element(chip("notes.md")).not.toBeInTheDocument();

  await box().click();
  await userEvent.keyboard("What is wrong here?{Enter}");
  await expect.poll(() => core.calls("sendMessage").length).toBe(1);
  const [, , text] = core.calls("sendMessage")[0];
  // quoted as the platform's shell reads a path with a space: '…' or "…" on Windows
  expect(text).toBe(`What is wrong here?\n\n${quotePath("/data/sessions/claude-code/ses_1/files/screen shot.png")}`);
  await expect.element(chip("screen shot.png")).not.toBeInTheDocument();
});

test("files alone can be sent, and a file still saving holds the send", async () => {
  await open();
  let finish: (saved: { name: string; path: string }) => void = () => {};
  core.answer("saveSessionFile", () => new Promise((done) => (finish = done)));
  const picker = document.querySelector<HTMLInputElement>('.thread-composer input[type="file"]')!;
  await userEvent.upload(picker, new File(["log"], "build.log", { type: "text/plain" }));
  await expect.element(chip("build.log")).toBeVisible();
  await expect.element(page.getByTestId("send-message")).toBeDisabled();

  finish({ name: "build.log", path: "/data/sessions/claude-code/ses_1/files/build.log" });
  await expect.element(page.getByTestId("send-message")).toBeEnabled();
  await page.getByTestId("send-message").click();
  await expect.poll(() => core.calls("sendMessage").length).toBe(1);
  expect(core.calls("sendMessage")[0][2]).toBe("/data/sessions/claude-code/ses_1/files/build.log");
});

test("a file attached after the box is opened again joins the files kept from before", async () => {
  await open();
  const picker = () => document.querySelector<HTMLInputElement>('.thread-composer input[type="file"]')!;
  await userEvent.upload(picker(), new File(["a"], "first.md", { type: "text/markdown" }));
  await expect.poll(() => sessionStorage.length).toBe(1);

  // leaving the session and coming back
  cleanup();
  await open();
  await expect.element(chip("first.md")).toBeVisible();
  await userEvent.upload(picker(), new File(["b"], "second.md", { type: "text/markdown" }));
  await expect.element(chip("second.md")).toBeVisible();
  await expect.element(chip("first.md")).toBeVisible();

  await page.getByTestId("send-message").click();
  await expect.poll(() => core.calls("sendMessage").length).toBe(1);
  expect(core.calls("sendMessage")[0][2]).toBe(
    "/data/sessions/claude-code/ses_1/files/first.md\n/data/sessions/claude-code/ses_1/files/second.md",
  );
});

test("Up and Down recall the messages sent before, then the text being typed", async () => {
  await open(["Run the tests", "Fix the lint", "Fix the lint", "Commit it"]);
  await box().click();
  await userEvent.keyboard("Half typed");
  // the caret at the end of the text moves to its start before a recall
  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(() => textOf(box().element())).toBe("Half typed");
  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(() => textOf(box().element())).toBe("Commit it");
  // a message sent twice in a row is recalled once
  await userEvent.keyboard("{ArrowUp}{ArrowUp}");
  await expect.poll(() => textOf(box().element())).toBe("Run the tests");
  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(() => textOf(box().element())).toBe("Run the tests");
  // a message recalled with Up shows with the caret at its start, which
  // Down moves to its end first
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(() => textOf(box().element())).toBe("Run the tests");
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(() => textOf(box().element())).toBe("Fix the lint");
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(() => textOf(box().element())).toBe("Commit it");
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(() => textOf(box().element())).toBe("Half typed");
});

test("in a message of several lines, the arrows reach its start or end before the next message", async () => {
  await open(["Older", "First line\nsecond line\nthird line"]);
  await box().click();
  await userEvent.keyboard("{ArrowUp}");
  const several = "First line\nsecond line\nthird line";
  await expect.poll(() => textOf(box().element())).toBe(several);
  const field = box().element();
  // where the caret is in the text
  const caret = () => {
    const at = getSelection()!.getRangeAt(0);
    const before = document.createRange();
    before.selectNodeContents(field);
    before.setEnd(at.startContainer, at.startOffset);
    return textOf(before.cloneContents()).length;
  };
  // each arrow moves the caret a line until it reaches the start or end of
  // the message, and only the next one leaves it
  const walk = async (key: string, to: number) => {
    for (let i = 0; i < 5 && caret() !== to; i++) {
      await userEvent.keyboard(key);
      await expect.poll(() => textOf(box().element())).toBe(several);
    }
    expect(caret()).toBe(to);
  };
  await walk("{ArrowDown}", several.length);
  await walk("{ArrowUp}", 0);
  await userEvent.keyboard("{ArrowUp}");
  await expect.poll(() => textOf(box().element())).toBe("Older");
});

test("a sent message ends the recall", async () => {
  await open(["Earlier"]);
  await box().click();
  await userEvent.keyboard("{ArrowUp}{Enter}");
  await expect.poll(() => core.calls("sendMessage").length).toBe(1);
  expect(core.calls("sendMessage")[0][2]).toBe("Earlier");
  await expect.poll(() => textOf(box().element())).toBe("");
  await userEvent.keyboard("{ArrowDown}");
  await expect.poll(() => textOf(box().element())).toBe("");
});

test("@ lists the reviews, and a chosen one goes in the message with how to read it", async () => {
  core.answer("listReviews", {
    reviews: [
      {
        id: "r_01M95JC1DSDFWZSDR00000004T",
        kind: "review",
        plugin: "markdown",
        title: "Session export spec",
        origin: { repo: null },
        requested_by: "codex",
        created_at: "2026-11-01T00:00:00Z",
      },
      {
        id: "r_01M95CRT8XDFWZSDR00000004H",
        kind: "review",
        plugin: "code-review",
        title: "Login change",
        origin: { repo: null },
        requested_by: "claude-code",
        created_at: "2026-11-05T00:00:00Z",
      },
    ],
    total: 2,
    has_more: false,
    next_cursor: null,
  });
  await open();
  await box().click();
  await userEvent.keyboard("Follow @exp");
  const list = page.getByRole("listbox", { name: "Sessions and reviews" });
  await expect
    .poll(() =>
      list
        .getByRole("option")
        .elements()
        .map((o) => o.textContent),
    )
    .toEqual([expect.stringContaining("Session export spec")]);
  expect(list.getByRole("img", { name: "Codex" }).element()).toBeTruthy();

  await userEvent.keyboard("{Enter}");
  await expect.poll(() => textOf(box().element())).toBe("Follow r_01M95JC1DSDFWZSDR00000004T ");
  // the review shows as a pill with its title
  await expect.element(box().getByText("Session export spec")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => core.calls("sendMessage").length).toBe(1);
  expect(core.calls("sendMessage")[0][2]).toBe(
    "Follow r_01M95JC1DSDFWZSDR00000004T\n\nTo read a review named here, run `pinrail show <id>`.",
  );
});

/** A session the @ list offers, as the core lists it. */
const listed = (id: string, name: string, more: Record<string, unknown> = {}) => ({
  agent: "codex",
  id,
  name,
  title: null,
  repo: null,
  last_at: "2026-12-01T00:00:00Z",
  archived_at: null,
  attention: "working",
  presence: { state: "working" },
  waiting: { questions: 0, reviews: 0 },
  ...more,
});

test("@ lists the other sessions above the reviews, and a chosen one shows as a pill with its name", async () => {
  core.answer("listReviews", {
    reviews: [
      {
        id: "r_01M95JC1DSDFWZSDR00000004T",
        kind: "review",
        plugin: "markdown",
        title: "Neon sign spec",
        origin: { repo: null },
        requested_by: "codex",
        created_at: "2026-11-01T00:00:00Z",
      },
    ],
    total: 1,
    has_more: false,
    next_cursor: null,
  });
  await open();
  core.answer("sessions", {
    sessions: [
      listed("ses_01M9EJEEHF581KQCG000000001", "Calm Neon", { title: "Dev server and proxy" }),
      // the session the message goes to is never offered
      listed("ses_1", "Brave Neodymium", { agent: "claude-code" }),
    ],
    total: 2,
    facets: { repos: [], unassigned: false },
  });
  await box().click();
  await userEvent.keyboard("Ask @neon");
  const list = page.getByRole("listbox", { name: "Sessions and reviews" });
  await expect
    .poll(() =>
      list
        .getByRole("option")
        .elements()
        .map((o) => o.textContent),
    )
    .toEqual([expect.stringContaining("Calm Neon"), expect.stringContaining("Neon sign spec")]);
  await expect.element(list.getByText("Sessions", { exact: true })).toBeVisible();
  await expect.element(list.getByText("Reviews", { exact: true })).toBeVisible();
  // the core was asked for the sessions an agent still runs
  expect(core.calls("sessions")[0][0]).toEqual({ attention: "needs_you,finished,working,idle,unknown", limit: "100" });

  await userEvent.keyboard("{Enter}");
  await expect.poll(() => textOf(box().element())).toBe("Ask ses_01M9EJEEHF581KQCG000000001 ");
  // the session shows as a pill with its name
  await expect.element(box().getByText("Calm Neon")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => core.calls("sendMessage").length).toBe(1);
  // the message holds the id alone: the pinrail skill says how to address it
  expect(core.calls("sendMessage")[0][2]).toBe("Ask ses_01M9EJEEHF581KQCG000000001");
});

test("a session id typed in the message becomes a pill with the session's name", async () => {
  await open();
  core.answer("sessions", (params: unknown) => ({
    sessions:
      (params as { q?: string }).q === "ses_01M9EJEEHF581KQCG000000002"
        ? [listed("ses_01M9EJEEHF581KQCG000000002", "Quiet Argon")]
        : [],
    total: 1,
    facets: { repos: [], unassigned: false },
  }));
  await box().click();
  await userEvent.keyboard("Ask ses_01M9EJEEHF581KQCG000000002 now");
  await expect.element(box().getByText("Quiet Argon")).toBeVisible();
  await expect.poll(() => textOf(box().element())).toBe("Ask ses_01M9EJEEHF581KQCG000000002 now");
});

test("a pill is one piece of the text: Backspace deletes it whole", async () => {
  core.answer("getReview", { id: "r_01M95JC1DSDFWZSDR0000000PL", kind: "review", plugin: "markdown", title: "Plan" });
  await open();
  await box().click();
  await userEvent.keyboard("Read r_01M95JC1DSDFWZSDR0000000PL ");
  await expect.element(box().getByText("Plan")).toBeVisible();
  // the space after it, then the pill, selected first
  await userEvent.keyboard("{Backspace}{Backspace}{Backspace}");
  await expect.poll(() => textOf(box().element())).toBe("Read ");
  await expect.element(box().getByText("Plan")).not.toBeInTheDocument();
});

test("a work item key typed or pasted becomes a pill once Pinrail knows its prefix", async () => {
  setItemPrefixes(["ACME"]);
  core.answer("item", { key: "ACME-7", title: "Fix the login", status: "open", repo: "acme/app" });
  await open();
  await box().click();
  await userEvent.keyboard("See ACME-7");
  // not while the key may still be typed
  expect(box().element().querySelector("[data-token]")).toBeNull();
  await userEvent.keyboard(" now");
  await expect.element(box().getByText("Fix the login")).toBeVisible();
  await expect.poll(() => textOf(box().element())).toBe("See ACME-7 now");

  const pasted = new DataTransfer();
  pasted.setData("text/plain", " and ACME-7");
  box()
    .element()
    .dispatchEvent(new ClipboardEvent("paste", { clipboardData: pasted, bubbles: true, cancelable: true }));
  await expect.poll(() => box().element().querySelectorAll("[data-token]").length).toBe(2);
  await expect.poll(() => textOf(box().element())).toBe("See ACME-7 now and ACME-7");
});

test("the first Backspace after a pill selects it, and the second deletes it", async () => {
  core.answer("listReviews", {
    reviews: [
      {
        id: "r_01M95JC1DSDFWZSDR0000000BK",
        kind: "review",
        plugin: "markdown",
        title: "Backspace plan",
        origin: { repo: null },
        requested_by: "codex",
        created_at: "2026-11-01T00:00:00Z",
      },
    ],
    total: 1,
    has_more: false,
    next_cursor: null,
  });
  await open();
  await box().click();
  await userEvent.keyboard("Read @back");
  await expect.element(page.getByRole("option")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  const pill = box().getByText("Backspace plan");
  await expect.element(pill).toBeVisible();
  // the space after the pill: the caret stays in text, where every engine
  // draws it
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => textOf(box().element())).toBe("Read r_01M95JC1DSDFWZSDR0000000BK");
  expect(getSelection()!.anchorNode!.nodeType).toBe(Node.TEXT_NODE);
  // the first Backspace selects the pill
  await userEvent.keyboard("{Backspace}");
  expect(box().element().querySelector(".ref-pill.is-selected")).not.toBeNull();
  expect(textOf(box().element())).toBe("Read r_01M95JC1DSDFWZSDR0000000BK");
  // the second deletes it, and typing goes on where it was
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => textOf(box().element())).toBe("Read ");
  await userEvent.keyboard("it");
  await expect.poll(() => textOf(box().element())).toBe("Read it");
});

test("a key other than Backspace lets go of a selected pill", async () => {
  core.answer("getReview", { id: "r_01M95JC1DSDFWZSDR0000000LG", kind: "review", plugin: "markdown", title: "Let go" });
  await open(["Read r_01M95JC1DSDFWZSDR0000000LG"]);
  await box().click();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(box().getByText("Let go")).toBeVisible();
  // Down takes the caret to the end of the recalled line
  await userEvent.keyboard("{ArrowDown}{Backspace}");
  expect(box().element().querySelector(".ref-pill.is-selected")).not.toBeNull();
  await userEvent.keyboard("!");
  await expect.poll(() => textOf(box().element())).toBe("Read r_01M95JC1DSDFWZSDR0000000LG!");
  expect(box().element().querySelector(".ref-pill.is-selected")).toBeNull();
});

test("Backspace twice after a pill that ends a recalled message deletes the pill", async () => {
  core.answer("getReview", {
    id: "r_01M95JC1DSDFWZSDR0000000RC",
    kind: "review",
    plugin: "markdown",
    title: "Recalled plan",
  });
  await open(["Read r_01M95JC1DSDFWZSDR0000000RC"]);
  await box().click();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(box().getByText("Recalled plan")).toBeVisible();
  await userEvent.keyboard("{ArrowDown}{Backspace}{Backspace}");
  await expect.poll(() => textOf(box().element())).toBe("Read ");
});

test("text typed beside a pill replaces the invisible anchor the caret stood in", async () => {
  setItemPrefixes(["ACME"]);
  core.answer("item", { key: "ACME-8", title: "Anchor", status: "open", repo: "acme/app" });
  await open();
  await box().click();
  await userEvent.keyboard("See ACME-8 ");
  await expect.element(box().getByText("Anchor")).toBeVisible();
  // the space, which leaves the caret in the anchor after the pill
  await userEvent.keyboard("{Backspace}aaaa");
  await expect.poll(() => textOf(box().element())).toBe("See ACME-8 aaaa");
  // an anchor left after the letters makes macOS draw the caret over them
  expect(box().element().textContent).not.toContain("​");
  await userEvent.keyboard("b");
  await expect.poll(() => textOf(box().element())).toBe("See ACME-8 aaaab");
});

test("a word typed against a pill gets a space, so the pill keeps its key", async () => {
  setItemPrefixes(["ACME"]);
  core.answer("item", { key: "ACME-9", title: "Glued", status: "open", repo: "acme/app" });
  await open();
  await box().click();
  await userEvent.keyboard("See ACME-9 ");
  await expect.element(box().getByText("Glued")).toBeVisible();
  await userEvent.keyboard("{Backspace}aa");
  await expect.poll(() => textOf(box().element())).toBe("See ACME-9 aa");
  // deleting the letters leaves the pill
  await userEvent.keyboard("{Backspace}{Backspace}");
  await expect.poll(() => textOf(box().element())).toBe("See ACME-9 ");
  await expect.element(box().getByText("Glued")).toBeVisible();
  // a word typed after the space, then the space deleted: the space is the
  // pill's, so Backspace selects the pill rather than gluing them
  await userEvent.keyboard("bb{ArrowLeft}{ArrowLeft}{Backspace}");
  expect(box().element().querySelector(".ref-pill.is-selected")).not.toBeNull();
  await userEvent.keyboard("{Backspace}");
  await expect.poll(() => textOf(box().element())).toBe("See bb");
});

test("a word typed before a pill gets a space too", async () => {
  setItemPrefixes(["ACME"]);
  core.answer("item", { key: "ACME-6", title: "Before", status: "open", repo: "acme/app" });
  await open();
  await box().click();
  await userEvent.keyboard("ACME-6 ");
  await expect.element(box().getByText("Before")).toBeVisible();
  // before the pill, where the letters go one after the other
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}ab");
  await expect.poll(() => textOf(box().element())).toBe("ab ACME-6 ");
  // Delete on the space selects the pill, and the next deletes both
  await userEvent.keyboard("{Delete}");
  expect(box().element().querySelector(".ref-pill.is-selected")).not.toBeNull();
  await userEvent.keyboard("{Delete}");
  await expect.poll(() => textOf(box().element())).toBe("ab ");
});

test("deleting what parts a pill from a word leaves a space between them", async () => {
  setItemPrefixes(["ACME"]);
  core.answer("item", { key: "ACME-5", title: "Parted", status: "open", repo: "acme/app" });
  await open();
  await box().click();
  await userEvent.keyboard("ACME-5 ,cd");
  await expect.element(box().getByText("Parted")).toBeVisible();
  await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{Backspace}{Backspace}");
  await expect.poll(() => textOf(box().element())).toBe("ACME-5 cd");
  await expect.element(box().getByText("Parted")).toBeVisible();
  // from the pill's side, Delete takes the word's first letter
  await userEvent.keyboard("{ArrowLeft}{Delete}");
  await expect.poll(() => textOf(box().element())).toBe("ACME-5 d");
  await expect.element(box().getByText("Parted")).toBeVisible();
});

test("# reads the work items again each time it opens, and offers done ones after the open ones", async () => {
  await open();
  core.answer("items", {
    items: [
      {
        key: "ACME-1",
        number: 1,
        title: "Login form",
        status: "open",
        repo: "acme/app",
        updated_at: "2026-11-01T00:00:00Z",
      },
    ],
  });
  await box().click();
  await userEvent.keyboard("#log");
  const list = page.getByRole("listbox", { name: "Work items" });
  await expect
    .poll(() =>
      list
        .getByRole("option")
        .elements()
        .map((o) => o.textContent),
    )
    .toEqual([expect.stringContaining("Login form")]);
  await userEvent.keyboard("{Escape} ");

  // meanwhile the item was done, and an older one matches too
  core.answer("items", {
    items: [
      {
        key: "ACME-1",
        number: 1,
        title: "Login form",
        status: "done",
        repo: "acme/app",
        updated_at: "2026-11-01T00:00:00Z",
      },
      {
        key: "ACME-2",
        number: 2,
        title: "Login page",
        status: "open",
        repo: "acme/app",
        updated_at: "2026-10-01T00:00:00Z",
      },
    ],
  });
  await userEvent.keyboard("#log");
  await expect
    .poll(() =>
      list
        .getByRole("option")
        .elements()
        .map((o) => o.textContent),
    )
    .toEqual([expect.stringContaining("ACME-2"), expect.stringContaining("ACME-1")]);
  const asked = core.calls("items").map(([params]) => (params as { status?: string }).status);
  expect(asked.at(-1)).toContain("done");
});

test("# takes several words, and steps aside once they match nothing", async () => {
  await open();
  core.answer("items", {
    items: [
      {
        key: "ACME-133",
        number: 133,
        title: "Ignore a late plugin view lookup after a review switch",
        status: "done",
        repo: "acme/app",
        updated_at: "2026-11-01T00:00:00Z",
      },
    ],
  });
  await box().click();
  await userEvent.keyboard("See #ignore la");
  const list = page.getByRole("listbox", { name: "Work items" });
  await expect
    .poll(() =>
      list
        .getByRole("option")
        .elements()
        .map((o) => o.textContent),
    )
    .toEqual([expect.stringContaining("ACME-133")]);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => textOf(box().element())).toBe("See ACME-133 ");

  // words after a # that match nothing are just words: Enter sends them
  await userEvent.keyboard("and #no such words");
  await expect.element(list).not.toBeInTheDocument();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => core.calls("sendMessage").length).toBe(1);
});

test("the button sends the next message to the agents running under the session too", async () => {
  const named = (id: string, handle: string | null, name: string) => ({
    agent: "codex",
    id,
    handle,
    name,
  });
  core.answer("runningUnder", [named("ses_2", "api", "Add the endpoint"), named("ses_3", null, "Write the docs")]);
  await open();
  const all = page.getByTestId("send-to-all");
  await expect.element(all).toHaveAttribute("aria-pressed", "false");
  await expect.element(all).toHaveTextContent("2");
  await all.click();
  await expect
    .element(page.getByTestId("message-to-all"))
    .toHaveTextContent("To this session and 2 agents: api, Write the docs");

  core.answer("sendMessage", {
    id: 1,
    copies: [{ ...named("ses_2", "api", ""), error: "It is gone." }],
  });
  await userEvent.keyboard("Pause{Enter}");
  await expect.poll(() => core.calls("sendMessage").length).toBe(1);
  expect(core.calls("sendMessage")[0][4]).toEqual({ under: true });
  await expect.element(page.getByText("The message was not sent to api.")).toBeVisible();

  // the next one goes to this session only
  await expect.element(page.getByTestId("message-to-all")).not.toBeInTheDocument();
  await userEvent.keyboard("Go on{Enter}");
  await expect.poll(() => core.calls("sendMessage").length).toBe(2);
  expect(core.calls("sendMessage")[1][4]).toBeUndefined();
});

test("a session with no agent running under it has no button to send to them", async () => {
  core.answer("runningUnder", []);
  await open();
  await expect.poll(() => core.calls("runningUnder").length).toBe(1);
  await expect.element(page.getByTestId("send-to-all")).not.toBeInTheDocument();
});
