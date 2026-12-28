// A session's details beside its thread, against the fake core: the
// messages that still wait on the agent show what they name as pills.
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { SessionMessage, WorkItem } from "../../api/types";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { setItemPrefixes } from "../../lib/markdown";
import { ThreadDetails } from "./ThreadDetails";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const queued = (text: string): SessionMessage => ({
  id: 3,
  text,
  sent_by: "person",
  sent_at: new Date(Date.now() - 60_000).toISOString(),
  delivered_at: null,
  state: "queued",
});

test("a message waiting on the agent shows the picks and the sessions it names as pills", async () => {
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
  const text =
    'Ask ses_01M9EJEEHF581KQCG000000001 about <pinrail-pick n="1" label="div#kpis" tab="7" url="http://localhost:5173/">main > div#kpis</pinrail-pick>';
  await render(
    <ThreadDetails
      session={null}
      waiting={[]}
      newest={[]}
      messages={[queued(text)]}
      sessionItems={[]}
      started={[]}
      entries={[]}
      onWaiting={() => {}}
      reviewLink={() => ({ to: "/", onClick: () => {} })}
      onItemLink={() => {}}
      onJump={() => {}}
    />,
  );
  const line = page.getByTestId("queued-message");
  await expect.element(line.getByText("Calm Neon")).toBeVisible();
  await expect.element(line.getByLabelText("Pick 1: div#kpis")).toBeVisible();
  await expect.element(line).not.toHaveTextContent("<pinrail-pick");
  await expect.element(line).not.toHaveTextContent("ses_01M9EJEEHF581KQCG000000001");
  // the pill opens the session
  await expect.element(line.getByRole("link", { name: "Calm Neon" })).toBeVisible();
});

const renderQueued = async (...messages: SessionMessage[]) => {
  await import("../../theme.css");
  await render(
    <div style={{ width: 280 }}>
      <ThreadDetails
        session={null}
        waiting={[]}
        newest={[]}
        messages={messages}
        sessionItems={[]}
        started={[]}
        entries={[]}
        onWaiting={() => {}}
        reviewLink={() => ({ to: "/", onClick: () => {} })}
        onItemLink={() => {}}
        onJump={() => {}}
      />
    </div>,
  );
  return page.getByTestId("queued-message");
};

test("a message waiting on the agent shows as Markdown", async () => {
  const line = await renderQueued(queued("**Approved** with one fix in `b01ea5fb`.\n\n- Rename the flag"));
  await expect.element(line.getByText("Approved", { exact: true })).toBeVisible();
  const at = line.element();
  expect(at.querySelector("strong")?.textContent).toBe("Approved");
  expect(at.querySelector("code")?.textContent).toBe("b01ea5fb");
  expect(at.querySelector("li")?.textContent).toBe("Rename the flag");
  expect(at.textContent).not.toContain("**");
  // it is short, so there is nothing to unfold
  expect(line.getByRole("button").elements()).toHaveLength(0);
});

test("a work item in a waiting message becomes a pill once its repository's keys are known", async () => {
  core.answer("item", { key: "PIN-7", title: "Fix the login", status: "open", repo: "acme/api" });
  const line = await renderQueued(queued("Do **PIN-7** next"));
  await expect.element(line.getByText("PIN-7")).toBeVisible();
  setItemPrefixes(["PIN"]);
  await expect.element(line.getByRole("link", { name: "PIN-7 Fix the login" })).toBeVisible();
});

test("a long message waiting on the agent unfolds and folds again", async () => {
  const long = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1} of the message.`).join("\n\n");
  const line = await renderQueued(queued(long));
  await expect.element(line.getByRole("button", { name: "Show more" })).toBeVisible();
  const folded = line.element().getBoundingClientRect().height;
  await line.getByRole("button", { name: "Show more" }).click();
  await expect.element(line.getByRole("button", { name: "Show less" })).toBeVisible();
  expect(line.element().getBoundingClientRect().height).toBeGreaterThan(folded * 2);
  await line.getByRole("button", { name: "Show less" }).click();
  await expect.poll(() => line.element().getBoundingClientRect().height).toBe(folded);
});

test("a person's message keeps its lines, and an agent's wraps as Markdown does", async () => {
  const from = { agent: "codex", session: "s-1", title: null } as unknown as SessionMessage["from"];
  const lines = await renderQueued(
    { ...queued("one\ntwo\nthree"), id: 1 },
    { ...queued("one\ntwo\nthree"), id: 2, from },
  );
  await expect.element(lines.first()).toBeVisible();
  const [person, agent] = lines.elements().map((el) => el.querySelector("p")!.getBoundingClientRect().height);
  expect(person).toBeCloseTo(agent * 3, 0);
});

const item = (number: number, status: WorkItem["status"], updated: string): WorkItem =>
  ({
    key: `PIN-${number}`,
    repo: "acme/api",
    number,
    title: `Item ${number}`,
    status,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: updated,
  }) as WorkItem;

test("the work items come by status, the latest active first within each", async () => {
  await render(
    <ThreadDetails
      session={null}
      waiting={[]}
      newest={[]}
      messages={[]}
      sessionItems={[
        item(1, "open", "2026-12-02T00:00:00Z"),
        item(2, "done", "2026-12-05T00:00:00Z"),
        item(3, "open", "2026-12-04T00:00:00Z"),
        item(4, "in_progress", "2026-12-01T00:00:00Z"),
        item(5, "done", "2026-12-03T00:00:00Z"),
      ]}
      started={[]}
      entries={[]}
      onWaiting={() => {}}
      reviewLink={() => ({ to: "/", onClick: () => {} })}
      onItemLink={() => {}}
      onJump={() => {}}
    />,
  );
  await expect.element(page.getByTestId("thread-work-items")).toBeVisible();
  const shown = page
    .getByTestId("thread-work-item")
    .elements()
    .map((e) => e.querySelector(".mono")?.textContent);
  expect(shown).toEqual(["PIN-4", "PIN-3", "PIN-1", "PIN-2", "PIN-5"]);
});
