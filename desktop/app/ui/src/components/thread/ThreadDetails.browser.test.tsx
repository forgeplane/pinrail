// A session's details beside its thread, against the fake core: the
// messages that still wait on the agent show what they name as pills.
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { SessionMessage, WorkItem } from "../../api/types";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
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
  // the row is a link: the pills in it are not links of their own
  expect(line.element().querySelector("a a, a [tabindex]")).toBeNull();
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
