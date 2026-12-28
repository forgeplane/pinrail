// A session's messages at component level, against the fake core: the
// buttons of a waiting message act once, however quickly they are clicked.
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { SessionMessage } from "../../api/types";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { setItemPrefixes } from "../../lib/markdown";
import { MessageBubble, MessageQueue } from "./messages";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const session = { agent: "claude-code", id: "s-1" };
const message = (extra: Partial<SessionMessage> = {}): SessionMessage => ({
  id: 7,
  text: "Run the tests",
  sent_by: "person",
  sent_at: new Date(Date.now() - 120_000).toISOString(),
  delivered_at: null,
  state: "queued",
  ...extra,
});

/** Answers `method` only when the returned function is called. */
function holdBack(method: "deleteMessage" | "typeMessage") {
  let answer = () => {};
  core.answer(method, () => new Promise<void>((resolve) => (answer = resolve)));
  return () => answer();
}

/** Clicks the button twice before anything can render in between. */
function clickTwice(button: ReturnType<typeof page.getByRole>) {
  const el = button.element() as HTMLButtonElement;
  el.click();
  el.click();
}

test("a second click on a waiting message's Delete deletes it once", async () => {
  const answer = holdBack("deleteMessage");
  const onChanged = vi.fn();
  await render(<MessageQueue messages={[message()]} session={session} onChanged={onChanged} />);
  const del = page.getByRole("button", { name: "Delete the message" });
  clickTwice(del);
  await expect.element(del).toBeDisabled();
  answer();
  await expect.poll(() => onChanged.mock.calls.length).toBe(1);
  expect(core.calls("deleteMessage")).toEqual([["claude-code", "s-1", 7]]);
});

test("a second click on Type now types the message once", async () => {
  const answer = holdBack("typeMessage");
  await render(<MessageQueue messages={[message({ held: "starting" })]} session={session} onChanged={() => {}} />);
  const type = page.getByRole("button", { name: "Type now" });
  clickTwice(type);
  await expect.element(type).toBeDisabled();
  answer();
  await expect.element(type).toBeEnabled();
  expect(core.calls("typeMessage")).toEqual([["claude-code", "s-1", 7]]);
});

test("a second click on a sent message's Delete deletes it once", async () => {
  const answer = holdBack("deleteMessage");
  const onDeleted = vi.fn();
  await render(<MessageBubble message={message()} session={session} onDeleted={onDeleted} />);
  const del = page.getByRole("button", { name: "Delete the message" });
  clickTwice(del);
  answer();
  await expect.poll(() => onDeleted.mock.calls.length).toBe(1);
  expect(core.calls("deleteMessage")).toEqual([["claude-code", "s-1", 7]]);
});

test("an unconfirmed message can be deleted", async () => {
  core.answer("deleteMessage", undefined);
  const onChanged = vi.fn();
  await render(<MessageQueue messages={[message({ state: "unconfirmed" })]} session={session} onChanged={onChanged} />);
  await page.getByRole("button", { name: "Delete the message" }).click();
  await expect.poll(() => onChanged.mock.calls.length).toBe(1);
  expect(core.calls("deleteMessage")).toEqual([["claude-code", "s-1", 7]]);
});

test("a message another agent's session sent names that session and links to it", async () => {
  await render(
    <MessageBubble
      message={message({
        state: "delivered",
        delivered_at: new Date().toISOString(),
        from: { agent: "codex", id: "ses_2", name: "Fix the login" },
      })}
      session={session}
      onDeleted={() => {}}
    />,
  );
  const link = page.getByRole("link", { name: "Fix the login" });
  await expect.element(link).toHaveAttribute("href", "/sessions/codex/ses_2");
  expect(page.getByTestId("message").element().textContent).toContain("From Fix the login");
  // the agent's icon beside it, where the person's messages have none
  await expect.element(page.getByRole("img", { name: "Codex" })).toBeVisible();
});

test("a message from the person names no session", async () => {
  await render(<MessageBubble message={message()} session={session} onDeleted={() => {}} />);
  await expect.element(page.getByText("Run the tests")).toBeVisible();
  expect(document.querySelector(".thread-message-from, .thread-message-avatar")).toBeNull();
});

test("a waiting message shows the elements picked in the browser as pills", async () => {
  const text =
    'Make this wider <pinrail-pick n="1" label="div#kpis" tab="7" url="http://localhost:5173/">main > div#kpis</pinrail-pick>';
  await render(<MessageQueue messages={[message({ text })]} session={session} onChanged={() => {}} />);
  const line = page.getByTestId("waiting-message");
  await expect.element(line.getByLabelText("Pick 1: div#kpis")).toBeVisible();
  await expect.element(line).not.toHaveTextContent("<pinrail-pick");
});

test("a waiting message shows a session it names as a pill with the session's name", async () => {
  core.answer("sessions", {
    sessions: [
      {
        agent: "codex",
        id: "ses_01M9EJEEHF581KQCG000000001",
        name: "Calm Neon",
        title: null,
        last_at: "2026-12-01T00:00:00Z",
        archived_at: null,
        waiting: { questions: 0, reviews: 0 },
      },
    ],
    total: 1,
    facets: { repos: [], unassigned: false },
  });
  const text = "ses_01M9EJEEHF581KQCG000000001 say hi to the agent";
  await render(<MessageQueue messages={[message({ text })]} session={session} onChanged={() => {}} />);
  const line = page.getByTestId("waiting-message");
  await expect.element(line.getByText("Calm Neon")).toBeVisible();
  await expect.element(line).not.toHaveTextContent("ses_01M9EJEEHF581KQCG000000001");
});

const markdown =
  "**Approved** with one fix.\n\n1. Rename `pair_host`\n2. Read [the docs](https://example.com)\n\nThen go on.";

test("a waiting message shows its Markdown on one line", async () => {
  await import("../../theme.css");
  await render(<MessageQueue messages={[message({ text: markdown })]} session={session} onChanged={() => {}} />);
  const line = page.getByTestId("waiting-message");
  await expect.element(line.getByText("Approved", { exact: true })).toBeVisible();
  expect(line.element().querySelector("strong")?.textContent).toBe("Approved");
  expect(line.element().querySelector("code")?.textContent).toBe("pair_host");
  await expect.element(line).not.toHaveTextContent("**");
  expect(line.element().getBoundingClientRect().height).toBe(26);
});

test("a click on a waiting message opens it whole, and a second click closes it", async () => {
  await import("../../theme.css");
  await render(<MessageQueue messages={[message({ text: markdown })]} session={session} onChanged={() => {}} />);
  const line = page.getByTestId("waiting-message");
  await line.getByRole("button", { name: /^Approved/ }).click();
  const open = page.getByTestId("waiting-message-open");
  await expect.element(open.getByText("Then go on.")).toBeVisible();
  await expect.element(open.getByRole("link", { name: "the docs" })).toBeVisible();
  await open.getByText("Then go on.").click();
  await expect.element(open).not.toBeInTheDocument();
  // its icon closes it too, for the keyboard
  await line.getByRole("button", { name: /^Approved/ }).click();
  await line.getByRole("button", { name: "Close the message" }).click();
  await expect.element(open).not.toBeInTheDocument();
});

test("a very long waiting message scrolls once it is open", async () => {
  await import("../../theme.css");
  const text = Array.from({ length: 60 }, (_, i) => `Paragraph ${i + 1}`).join("\n\n");
  await render(<MessageQueue messages={[message({ text })]} session={session} onChanged={() => {}} />);
  await page.getByRole("button", { name: /^Paragraph 1/ }).click();
  const open = page.getByTestId("waiting-message-open");
  await expect.element(open).toBeVisible();
  const at = open.element();
  expect(at.getBoundingClientRect().height).toBeLessThanOrEqual(320);
  expect(at.scrollHeight).toBeGreaterThan(at.clientHeight);
});

test("a sent message that names a work item stays inside a narrow thread", async () => {
  await import("../../theme.css");
  setItemPrefixes(["PIN"]);
  core.answer("item", {
    key: "PIN-1264",
    title: "Add retry, dialog and long-answer rules to the delegating skill",
    status: "in_progress",
    repo: "forgeplane/pinrail",
  });
  await render(
    <div className="thread-items" style={{ width: 460, height: 300 }}>
      <MessageBubble
        message={message({ text: "Do PIN-1264 short and concise" })}
        session={session}
        onDeleted={() => {}}
      />
    </div>,
  );
  await expect.element(page.getByRole("link", { name: /PIN-1264/ })).toBeVisible();
  const thread = document.querySelector(".thread-items")!;
  expect(thread.scrollWidth).toBeLessThanOrEqual(thread.clientWidth);
});
