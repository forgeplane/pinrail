// A session's thread at component level, against the fake core: its header
// and renaming in place, its timeline, and what its notices change.
import { textOf } from "./PillField";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Notice, Review, SessionMessage, SessionStatus, SessionTurn } from "../api/types";
import { core } from "../testing/core";
import { session } from "../testing/items";
import { cleanup, render } from "../testing/render";
import { Thread } from "./Thread";
import { takeRequestedHost } from "../lib/hosts";
import { rememberSessions } from "../lib/knownSessions";
import "../theme.css";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));
// what a session's agent did with other sessions, as the test sets it
const delegated = vi.hoisted(() => ({ answer: { runs: [], sent: [] } as unknown, reads: 0 }));
// the session's own runs, as the test sets them
const sessionRuns = vi.hoisted(() => ({ runs: [] as unknown[] }));
// the hosts, as the test sets them
const hostList = vi.hoisted(() => ({ hosts: [] as unknown[] }));
vi.mock("../api/runtime", async (real) => {
  const actual = await real<typeof import("../api/runtime")>();
  return {
    ...actual,
    runtime: {
      ...actual.runtime,
      runs: async () => ({ runs: structuredClone(sessionRuns.runs) }),
      hosts: async () => structuredClone(hostList.hosts),
      delegated: async () => {
        delegated.reads++;
        return structuredClone(delegated.answer);
      },
    },
  };
});

// wide enough for the details beside the thread; a test of a narrow page
// sets its own
beforeEach(async () => {
  await page.viewport(1400, 800);
});

afterEach(() => {
  cleanup();
  core.reset();
  delegated.answer = { runs: [], sent: [] };
  delegated.reads = 0;
  sessionRuns.runs = [];
  hostList.hosts = [];
});

const step = (id: number, text: string, kind: SessionStatus["kind"] = "step"): SessionStatus => ({
  id,
  text,
  kind,
  at: `2026-11-19T09:0${id}:00Z`,
});

/** The thread of session `s-1`, with these statuses, as the core keeps it. */
async function open(statuses: SessionStatus[], fields: Parameters<typeof session>[0] = { id: "s-1" }) {
  const shown = { session: session(fields), items: [], statuses, messages: [] };
  core.answer("session", () => shown);
  core.answer("items", { items: [] });
  core.answer("renameSession", (_agent: unknown, _id: unknown, name: unknown) => {
    shown.session = { ...shown.session, name: name as string | null };
  });
  // a column of a fixed height, as in the app, where the thread's footer
  // growing does not grow the thread
  await render(
    <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
      <Thread session={{ agent: "claude-code", id: "s-1" }} />
    </div>,
    { route: "/sessions/claude-code/s-1" },
  );
  await expect.element(heading()).toBeVisible();
  return shown;
}

const heading = () => page.getByTestId("thread").getByRole("heading", { level: 1 });

/** The server `box`, with the link to its host in `connection`. */
const box = (connection: Record<string, unknown>) => ({
  id: "h_box",
  name: "box",
  kind: "ssh",
  target: "ssh://dev@box",
  created_at: "2026-11-19T09:00:00Z",
  last_seen_at: null,
  link: { enabled: true, state: "logged_in", connection: { enabled: true, ...connection } },
});

describe("a session on a server", () => {
  test("names the server in its header and its details", async () => {
    hostList.hosts = [box({ state: "ready" })];
    await open([], { id: "s-1", title: "Fix the login", host: "h_box" });
    const badge = page.getByTestId("session-host");
    await expect.element(badge).toHaveTextContent("box");
    // beside the title, not on the line under it
    expect(badge.element().closest(".thread-title-row")).not.toBeNull();
    const details = page.getByRole("complementary", { name: "Session details" });
    await expect.element(details.getByText("box", { exact: true })).toBeVisible();
  });

  test("the server's badge opens its page in Settings", async () => {
    hostList.hosts = [box({ state: "ready" })];
    await open([], { id: "s-1", title: "Fix the login", host: "h_box" });
    const asked: unknown[] = [];
    const listen = (event: Event) => asked.push((event as CustomEvent).detail);
    window.addEventListener("pinrail:settings", listen);
    try {
      await page.getByTestId("session-host").click();
      expect(asked).toEqual(["hosts"]);
      expect(takeRequestedHost()).toBe("h_box");
    } finally {
      window.removeEventListener("pinrail:settings", listen);
    }
  });

  test("in a narrow header the badge is the server's icon, and the title stays", async () => {
    await page.viewport(520, 800);
    hostList.hosts = [box({ state: "ready" })];
    await open([], { id: "s-1", title: "Fix the login redirect of the admin pages", host: "h_box" });
    const badge = page.getByRole("button", { name: "Runs on the host box" });
    await expect.element(badge).toBeVisible();
    await expect.element(badge.getByText("box")).not.toBeVisible();
    expect(heading().element().getBoundingClientRect().width).toBeGreaterThan(60);
  });

  test("the line under the title leaves the agent to its icon", async () => {
    await open([], { id: "s-1", title: "Fix the login" });
    const line = document.querySelector(".thread-meta-where")!;
    expect(line.textContent).toBe("acme/appmain");
  });

  test("its header says when the server is not connected", async () => {
    hostList.hosts = [box({ state: "reconnecting", next_in: 30, reason: "connection refused" })];
    await open([], { id: "s-1", title: "Fix the login", host: "h_box" });
    await expect.element(page.getByTestId("session-host")).toHaveTextContent("Reconnecting to box, next try in 30 s");
  });

  test("its header says why the server is not connected, and opens the server's page", async () => {
    hostList.hosts = [box({ state: "taken_over", by: { name: "MacBook", since: null, agents: 1 } })];
    await open([], { id: "s-1", title: "Fix the login", host: "h_box" });
    const chip = page.getByTestId("session-host");
    await expect.element(chip).toHaveTextContent("box is in use by MacBook");
    await chip.click();
    const popover = page.getByRole("dialog", { name: "box is in use by MacBook" });
    await expect.element(popover.getByText("Pinrail", { exact: true })).toBeVisible();
    const asked: unknown[] = [];
    const listen = (event: Event) => asked.push((event as CustomEvent).detail);
    window.addEventListener("pinrail:settings", listen);
    try {
      await popover.getByRole("button", { name: "Open box in Settings" }).click();
      expect(asked).toEqual(["hosts"]);
      expect(takeRequestedHost()).toBe("h_box");
    } finally {
      window.removeEventListener("pinrail:settings", listen);
    }
    await expect.element(popover).not.toBeInTheDocument();
  });

  test("a session on this computer names no host", async () => {
    hostList.hosts = [box({ state: "ready" })];
    await open([], { id: "s-1", title: "Fix the login" });
    const details = page.getByRole("complementary", { name: "Session details" });
    await expect.element(details.getByText("Folder")).toBeVisible();
    expect(details.getByText("Host", { exact: true }).query()).toBeNull();
  });
});

describe("the thread's header", () => {
  test("names the session by its stage, with its generated name in the details, not the header", async () => {
    await open([step(1, "Fix the login", "start")], { id: "s-1", title: "Fix the login" });
    await expect.element(heading()).toHaveTextContent("Fix the login");
    const details = page.getByRole("complementary", { name: "Session details" });
    await expect.element(details.getByText("Happy Hydrogen")).toBeVisible();
    expect(document.querySelector(".thread-meta")?.textContent).not.toContain("Happy Hydrogen");
  });

  test("a narrow header leaves the start time out", async () => {
    await page.viewport(700, 600);
    await open([step(1, "Fix the login", "start")], { id: "s-1", title: "Fix the login" });
    await expect.element(heading()).toHaveTextContent("Fix the login");
    await expect.element(page.getByTestId("thread").getByText(/^started /)).not.toBeVisible();
  });

  test("a narrow page hides the details at first, and shows them over the thread when asked", async () => {
    await page.viewport(760, 600);
    await open([step(1, "Fix the login", "start")], { id: "s-1", title: "Fix the login" });
    await expect.element(heading()).toHaveTextContent("Fix the login");
    const details = page.getByRole("complementary", { name: "Session details" });
    await expect.element(details).not.toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Show the session's details" }));
    await expect.element(details).toBeVisible();
    await expect.element(details).toHaveClass(/is-over/);
    await userEvent.keyboard("{Escape}");
    await expect.element(details).not.toBeInTheDocument();
  });

  test("without a stage, by its generated name", async () => {
    await open([]);
    await expect.element(heading()).toHaveTextContent("Happy Hydrogen");
  });

  test("a click on the name renames it in place, and Enter saves it", async () => {
    await open([step(1, "Fix the login", "start")], { id: "s-1", title: "Fix the login" });
    await userEvent.click(heading().getByRole("button"));
    const field = heading().getByRole("textbox");
    await expect.element(field).toHaveFocus();
    await userEvent.fill(field, "Auth fixes");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => core.calls("renameSession")).toEqual([["claude-code", "s-1", "Auth fixes"]]);
    await expect.element(heading()).toHaveTextContent("Auth fixes");
  });

  test("Esc leaves the name as it was", async () => {
    await open([], { id: "s-1" });
    await userEvent.click(heading().getByRole("button"));
    await userEvent.fill(heading().getByRole("textbox"), "Never mind");
    await userEvent.keyboard("{Escape}");
    await expect.element(heading()).toHaveTextContent("Happy Hydrogen");
    expect(core.calls("renameSession")).toEqual([]);
  });
});

describe("the timeline", () => {
  test("shows the statuses in order", async () => {
    await open([step(1, "Fix the login", "start"), step(2, "Reading the code"), step(3, "Writing the test")], {
      id: "s-1",
      title: "Fix the login",
    });
    const thread = page.getByTestId("thread");
    await expect.element(thread.getByText("Writing the test")).toBeVisible();
    const text = (await thread.element()).textContent ?? "";
    expect(text.indexOf("Reading the code")).toBeLessThan(text.indexOf("Writing the test"));
  });

  test("a status the agent reports shows without a reload of the page", async () => {
    const shown = await open([step(1, "Fix the login", "start")], { id: "s-1", title: "Fix the login" });
    shown.statuses = [...shown.statuses, step(2, "Running the tests")];
    core.notice({
      kind: "session_status",
      session: { agent: "claude-code", id: "s-1", status: step(2, "Running the tests") },
    } as unknown as Notice);
    await expect.element(page.getByTestId("thread").getByText("Running the tests")).toBeVisible();
  });

  test("a status of another session changes nothing here", async () => {
    await open([step(1, "Fix the login", "start")], { id: "s-1", title: "Fix the login" });
    const loads = core.calls("session").length;
    core.notice({
      kind: "session_status",
      session: { agent: "claude-code", id: "s-other", status: step(9, "Elsewhere") },
    } as unknown as Notice);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(core.calls("session").length).toBe(loads);
  });
});

test("a resync reads the open thread again", async () => {
  const shown = await open([step(1, "Reading the code")]);
  const reads = core.calls("session").length;
  shown.statuses = [...shown.statuses, step(2, "Writing the fix")];
  core.notice({ event_id: 20, kind: "resync" } as unknown as Notice);
  await expect.element(page.getByTestId("thread").getByText("Writing the fix")).toBeInTheDocument();
  expect(core.calls("session").length).toBeGreaterThan(reads);
});

describe("scrolling", () => {
  /** A thread of many notes, in a box of a fixed height, with the app's
   *  styles, so that its timeline scrolls. */
  async function tall() {
    await import("../theme.css");
    const notes = Array.from({ length: 30 }, (_, i) =>
      step(i + 1, `Note ${i + 1}\n\n${"Some words. ".repeat(20)}`, "note"),
    );
    const shown = { session: session({ id: "s-1", title: "Long work" }), items: [], statuses: notes, messages: [] };
    core.answer("session", () => shown);
    core.answer("items", { items: [] });
    await render(
      <div style={{ height: 500, display: "flex", flexDirection: "column" }}>
        <Thread session={{ agent: "claude-code", id: "s-1" }} />
      </div>,
      { route: "/sessions/claude-code/s-1" },
    );
    await expect.element(page.getByTestId("thread").getByText("Note 30")).toBeInTheDocument();
    const timeline = document.querySelector<HTMLElement>(".thread-items")!;
    await expect.poll(() => timeline.scrollHeight).toBeGreaterThan(timeline.clientHeight * 2);
    const add = (n: number) => {
      shown.statuses = [...shown.statuses, step(n, `Note ${n}`, "note")];
      core.notice({
        kind: "session_status",
        session: { agent: "claude-code", id: "s-1", status: step(n, `Note ${n}`, "note") },
      } as unknown as Notice);
    };
    return { timeline, add };
  }
  const atEnd = (el: HTMLElement) => el.scrollHeight - el.scrollTop - el.clientHeight < 4;

  test("a thread left on its page opens in the side panel at the entry it was left at", async () => {
    await import("../theme.css");
    // a session of its own: the runs and the place of a session are kept
    const me = { agent: "claude-code", id: "s-joined" };
    sessionRuns.runs = [
      {
        id: "run-1",
        host: "h",
        agent: "claude-code",
        state: "ended",
        terminal: null,
        folder: "/work/app",
        started_at: "2026-11-19T09:00:00Z",
        ended_at: "2026-11-19T11:00:00Z",
        end_reason: "stopped",
        exit_code: null,
        exit_signal: null,
        session: me,
      },
    ];
    const notes = Array.from({ length: 30 }, (_, i): SessionStatus => ({
      id: i + 1,
      text: `Note ${i + 1}\n\n${"Some words. ".repeat(20)}`,
      kind: "note",
      at: `2026-11-19T09:${String(i + 1).padStart(2, "0")}:00Z`,
    }));
    const shown = {
      session: session({ id: "s-joined", title: "Long work" }),
      items: [],
      statuses: notes,
      messages: [],
    };
    core.answer("session", () => shown);
    core.answer("items", { items: [] });
    const thread = (inPanel = false) => (
      <div style={{ height: 500, display: "flex", flexDirection: "column" }}>
        <Thread session={me} inPanel={inPanel} />
      </div>
    );
    const { unmount } = await render(thread(), { route: "/sessions/claude-code/s-joined" });
    // the session's start and its first run, joined in the first line
    await expect
      .poll(() => document.querySelector(".thread-items > :first-child")?.getAttribute("data-testid"))
      .toBe("run-line");
    const timeline = document.querySelector<HTMLElement>(".thread-items")!;
    await expect.poll(() => timeline.scrollHeight).toBeGreaterThan(timeline.clientHeight * 2);
    // the start of the entry at the top of the timeline in the page
    const top = () => {
      const el = document.querySelector<HTMLElement>(".thread-items")!;
      const at = el.getBoundingClientRect().top;
      const kid = [...el.children].find((k) => k.getBoundingClientRect().bottom > at);
      return kid?.textContent?.match(/Note \d+/)?.[0];
    };
    // left in the middle, once it has settled at its end
    await expect.poll(() => atEnd(timeline)).toBe(true);
    await new Promise((r) => setTimeout(r, 500));
    timeline.scrollTop = Math.round(timeline.scrollHeight / 2);
    await expect.element(toEnd()).toBeVisible();
    const left = top();
    expect(left).toMatch(/^Note \d+$/);
    unmount();
    // the side panel draws no runs, so its first line is the session's start alone
    await render(thread(true), { route: "/sessions/claude-code/s-joined" });
    await expect.poll(() => (document.querySelector(".thread-items") ? top() : null)).toBe(left);
  });
  const toEnd = () => page.getByRole("button", { name: "Scroll to the newest message" });

  test("the thread opens at its newest entry, and stays there as entries arrive", async () => {
    const { timeline, add } = await tall();
    await expect.poll(() => atEnd(timeline)).toBe(true);
    await expect.element(toEnd()).not.toBeInTheDocument();
    add(31);
    await expect.element(page.getByTestId("thread").getByText("Note 31")).toBeInTheDocument();
    await expect.poll(() => atEnd(timeline)).toBe(true);
  });

  test("scrolled up, it keeps its place as entries arrive, and the button takes it to the end", async () => {
    const { timeline, add } = await tall();
    await expect.poll(() => atEnd(timeline)).toBe(true);
    timeline.scrollTop = 200;
    await expect.element(toEnd()).toBeVisible();
    add(31);
    await expect.element(page.getByTestId("thread").getByText("Note 31")).toBeInTheDocument();
    expect(timeline.scrollTop).toBe(200);
    await userEvent.click(toEnd());
    await expect.poll(() => atEnd(timeline)).toBe(true);
  });
});

test("scrolled near the top of a long thread, older entries are drawn above and what shows stays in place", async () => {
  await import("../theme.css");
  const notes = Array.from({ length: 300 }, (_, i) =>
    step(i + 1, `Note ${i + 1}\n\n${"Some words. ".repeat(20)}`, "note"),
  );
  core.answer("session", () => ({
    // a session of its own: the tests above leave s-1 at a place further up,
    // where it would open with every entry drawn
    session: session({ id: "s-long", title: "Long work" }),
    items: [],
    statuses: notes,
    messages: [],
  }));
  core.answer("items", { items: [] });
  await render(
    <div style={{ height: 500, display: "flex", flexDirection: "column" }}>
      <Thread session={{ agent: "claude-code", id: "s-long" }} />
    </div>,
    { route: "/sessions/claude-code/s-long" },
  );
  await expect.element(page.getByTestId("thread").getByText("Note 300")).toBeInTheDocument();
  const timeline = document.querySelector<HTMLElement>(".thread-items")!;
  const drawn = () => timeline.children.length;
  await expect.poll(drawn).toBeGreaterThan(0);
  // settled at its end, laid out and with its scroll seen: scrolled up any
  // sooner, it would still follow its end and go back there
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  let height = -1;
  for (let still = 0; still < 3;) {
    await frame();
    const atEnd = timeline.scrollHeight - timeline.clientHeight - timeline.scrollTop < 1;
    still = atEnd && timeline.scrollHeight === height ? still + 1 : 0;
    height = timeline.scrollHeight;
  }
  const before = drawn();
  // the entry at the top of the view, and where it is
  const top = () => timeline.getBoundingClientRect().top + 10;
  timeline.scrollTop = 600;
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const seen = [...timeline.children].find((el) => {
    const box = el.getBoundingClientRect();
    return box.top <= top() && box.bottom > top();
  })!;
  const at = seen.getBoundingClientRect().top;
  await expect.poll(drawn).toBeGreaterThan(before);
  await new Promise((resolve) => requestAnimationFrame(resolve));
  expect(Math.abs(seen.getBoundingClientRect().top - at)).toBeLessThan(2);
});

test("a stage not drawn yet, clicked at the thread's end, is scrolled to", async () => {
  await import("../theme.css");
  // a hundred entries, of which the first stage is among the older ones
  // drawn only when asked for; a session of its own, which no test before
  // opened
  const statuses = Array.from({ length: 100 }, (_, i) =>
    i % 25 === 0
      ? step(i + 1, `Stage ${i + 1}`, "start")
      : step(i + 1, `Note ${i + 1}\n\n${"Some words. ".repeat(20)}`, "note"),
  );
  core.answer("session", () => ({
    session: session({ id: "s-stages", title: "Long work" }),
    items: [],
    statuses,
    messages: [],
  }));
  core.answer("items", { items: [] });
  await render(
    <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
      <Thread session={{ agent: "claude-code", id: "s-stages" }} />
    </div>,
    { route: "/sessions/claude-code/s-stages" },
  );
  await expect.element(page.getByTestId("thread").getByText("Note 100")).toBeInTheDocument();
  expect(document.getElementById("status-1")).toBeNull();
  await userEvent.click(page.getByTestId("stage").first());
  const timeline = document.querySelector<HTMLElement>(".thread-items")!;
  // a smooth scroll over thousands of pixels, which Chromium takes more
  // than a second over
  await expect
    .poll(
      () => {
        const target = document.getElementById("status-1")?.getBoundingClientRect();
        const view = timeline.getBoundingClientRect();
        return !!target && target.bottom > view.top && target.top < view.bottom;
      },
      { timeout: 5_000 },
    )
    .toBe(true);
});

describe("the session's details", () => {
  const details = () => page.getByTestId("thread").getByRole("definition");

  test("show the agent's own id for the session as Agent session", async () => {
    await open([], { id: "ses_01ABC", agent_session: "3f2a9c1e-5b7d" });
    await expect.element(page.getByTestId("thread").getByText("Agent session")).toBeVisible();
    await expect.element(details().filter({ hasText: "3f2a9c1e-5b7d" })).toBeVisible();
    await expect.element(page.getByTestId("thread").getByText("ses_01ABC")).not.toBeInTheDocument();
  });

  test("say the agent's id is not known yet before the agent reports it", async () => {
    await open([], { id: "ses_01ABC", agent_session: null });
    await expect.element(page.getByTestId("thread").getByText("Agent session")).toBeVisible();
    await expect.element(details().filter({ hasText: "Not known yet" })).toBeVisible();
  });
});

describe("a question opened in its session's thread", () => {
  const question = {
    id: "r_q1",
    kind: "question",
    title: "Commit this?",
    plugin: "",
    status: "pending",
    requested_by: "claude-code",
    session: "s-1",
    origin: { repo: "acme/app" },
    created_at: "2026-11-19T09:30:00Z",
    payload: { questions: [{ id: "q1", question: "Commit this?", answer: "yes-no" }] },
    summary: { counts: [] },
    items: [],
    attachments: [],
  } as unknown as Review;
  // a long session: an hour of work before the question, and as much after
  const statuses = Array.from({ length: 120 }, (_, i) => ({
    id: i + 1,
    text: `Step ${i + 1}`,
    kind: "note" as SessionStatus["kind"],
    at: new Date(Date.parse("2026-11-19T09:00:00Z") + i * 30_000).toISOString(),
  }));

  test("shows the question at once, and in view once the session has loaded", async () => {
    let arrive: (value: unknown) => void = () => {};
    const thread = new Promise((resolve) => (arrive = resolve));
    core.answer("session", () => thread);
    core.answer("items", { items: [] });
    core.answer("getReview", question);
    await page.viewport(900, 600);
    // as the inbox's side panel holds it: a fixed height, with the app's styles
    await render(
      <div style={{ height: 600, display: "flex", flexDirection: "column" }}>
        <div className="review-page thread-page in-panel" style={{ flex: 1, minHeight: 0 }}>
          <Thread focus={question} inPanel />
        </div>
      </div>,
      { route: "/" },
    );
    // the question before the rest of the session
    await expect.element(page.getByTestId("question-set")).toBeVisible();
    arrive({ session: session({ id: "s-1" }), items: [question], statuses, messages: [] });
    await expect.element(page.getByText("Step 120")).toBeInTheDocument();
    await expect.element(page.getByTestId("question-set")).toBeInViewport();
  });
});

describe("the line above the message box", () => {
  test("says the agent works while a review waits on the person", async () => {
    const now = new Date().toISOString();
    await open([], {
      id: "s-1",
      attention: "needs_you",
      waiting: { questions: 0, reviews: 1 },
      presence: {
        state: "working",
        wait: null,
        stop_reason: null,
        since: now,
        turn: 2,
        turn_started: now,
        finished_at: null,
        seen_at: null,
        updated_at: now,
        attention: "needs_you",
      },
    });
    await expect.element(page.getByTestId("turn-working")).toBeVisible();
  });
});

describe("the message box", () => {
  const turn = (n: number, prompt: string, cut = false): SessionTurn => ({
    turn: n,
    agent_turn: null,
    started_at: `2026-11-19T09:0${n}:00Z`,
    ended_at: `2026-11-19T09:0${n}:30Z`,
    end_kind: "done",
    prompt,
    prompt_cut: cut,
    reply: "Done.",
    reply_cut: false,
  });
  const message = (id: number, text: string, at: string): SessionMessage => ({
    id,
    text,
    sent_by: "person",
    sent_at: at,
    delivered_at: at,
    state: "delivered",
  });

  test("Up recalls the prompts typed in the terminal and the messages sent, newest first", async () => {
    core.answer("session", () => ({
      session: session({ id: "s-1" }),
      items: [],
      statuses: [],
      // the message typed into the terminal starts turn 3 with the same text
      messages: [message(1, "Commit it", "2026-11-19T09:02:50Z")],
      turns: [turn(1, "Run the tests"), turn(2, "A".repeat(4000), true), turn(3, "Commit it")],
    }));
    core.answer("items", { items: [] });
    await render(<Thread session={{ agent: "claude-code", id: "s-1" }} />, { route: "/sessions/claude-code/s-1" });
    const box = page.getByRole("textbox", { name: "Message to the agent" });
    await box.click();
    await userEvent.keyboard("{ArrowUp}");
    await expect.poll(() => textOf(box.element())).toBe("Commit it");
    // a prompt cut short is left out
    await userEvent.keyboard("{ArrowUp}");
    await expect.poll(() => textOf(box.element())).toBe("Run the tests");
  });
});

test("a started session names the session that started it, and that session lists the sessions it started", async () => {
  const shown = {
    session: session({ id: "s-1", parent: { agent: "claude-code", id: "p", name: "Delegate the fixes" } }),
    items: [],
    statuses: [],
    messages: [],
  };
  core.answer("session", () => shown);
  core.answer("items", { items: [] });
  core.answer("sessions", { sessions: [], total: 0 });
  await render(<Thread session={{ agent: "claude-code", id: "s-1" }} />, { route: "/sessions/claude-code/s-1" });
  const from = page.getByRole("link", { name: "Delegate the fixes" });
  await expect.element(from).toHaveAttribute("href", "/sessions/claude-code/p");
  // it started none
  expect(core.calls("sessions")[0]).toEqual([expect.objectContaining({ parent: "claude-code/s-1" })]);
  expect(page.getByTestId("thread-started-sessions").elements()).toHaveLength(0);
  cleanup();
  core.reset();

  // the session that started two
  core.answer("session", () => ({ ...shown, session: session({ id: "p", title: "Delegate the fixes" }) }));
  core.answer("items", { items: [] });
  const working = (id: string, title: string, text: string) => ({
    ...session({ id, title, attention: "working" }),
    status: { id: 1, kind: "step" as const, text, at: "2026-11-19T09:00:00Z" },
    presence: {
      state: "working" as const,
      wait: null,
      stop_reason: null,
      since: "2026-11-19T09:00:00Z",
      turn: 1,
      turn_started: null,
      finished_at: null,
      seen_at: null,
      updated_at: "2026-11-19T09:00:00Z",
      attention: "working" as const,
    },
  });
  // some of the many it started, newest first
  const started = [
    session({ id: "c-2", title: "Fix the cache", attention: "finished" }),
    session({ id: "c-1", agent: "codex", title: "Fix the login", waiting: { questions: 1, reviews: 0 } }),
    session({ id: "c-3", agent: "antigravity", title: "Fix the docs" }),
    session({ id: "c-4", agent: "opencode", title: "Fix the paths" }),
    working("c-5", "Fix the tests", "Running them again"),
    { ...working("c-6", "Fix the build", ""), attention: "stopped" as const },
    // what one of them started, which asks the person something
    session({
      id: "g-1",
      title: "Find the flaky test",
      parent: { agent: "claude-code", id: "c-5" },
      waiting: { questions: 1, reviews: 0 },
    }),
  ];
  core.answer("sessions", { sessions: started, total: 60 });
  await render(<Thread session={{ agent: "claude-code", id: "p" }} />, { route: "/sessions/claude-code/p" });
  const button = page.getByTestId("thread-started-sessions");
  // the count of them all, and three of their agents with how many more
  await expect.poll(() => button.element().textContent).toContain("60 started sessions");
  expect(button.element().textContent).toContain("+1");
  await button.click();
  const menu = page.getByRole("menu", { name: "Started sessions" });
  // by state: those that need the person first, or that started one that
  // does, and the stopped ones left out
  const CLOSED = ["Fix the login", "Fix the tests", "Fix the cache", "Fix the docs", "Fix the paths", undefined];
  const entries = () =>
    menu
      .getByRole("menuitem")
      .elements()
      .map((e) => e.querySelector(".menu-label")?.textContent);
  await expect.poll(entries).toEqual(CLOSED);
  const headings = () => [...menu.element().querySelectorAll(".menu-heading")].map((e) => e.textContent);
  expect(headings()).toEqual(["Needs you 2", "Finished and idle 3"]);
  expect(button.element().textContent).toContain("2 need you");
  const row = (name: RegExp) => menu.getByRole("menuitem", { name });
  expect(row(/Fix the login/).element().textContent).toContain("1 question for you");
  expect(row(/Fix the tests/).element().textContent).toContain("Running them again");

  // what one started shows under it, and hides again with the keyboard
  await row(/Fix the tests/)
    .getByTitle("Show the sessions it started")
    .click();
  await expect.poll(entries).toEqual(["Fix the login", "Fix the tests", "Find the flaky test", ...CLOSED.slice(2)]);
  (row(/Fix the tests/).element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.poll(entries).toEqual(CLOSED);
  await row(/Stopped/).click();
  await expect.element(row(/Fix the build/)).toBeVisible();
  await menu.getByRole("menuitem", { name: /Fix the cache/ }).click();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
});

test("the thread shows the sessions its agent started, messaged and stopped, and reads them again on its messages", async () => {
  const me = { agent: "claude-code", id: "s-1" };
  const child = { agent: "codex", id: "c-1", agent_session: null, name: "Fix the login" };
  const LONG = `Now **say goodbye** in \`bye.ts\`:\n\n${"- once more\n".repeat(8)}\nThen stop.`;
  delegated.answer = {
    runs: [
      {
        id: "run-1",
        host: "h",
        agent: "codex",
        state: "ended",
        terminal: null,
        folder: "/work",
        started_at: "2026-11-19T09:01:00Z",
        ended_at: "2026-11-19T09:05:00Z",
        end_reason: "stopped",
        exit_code: null,
        exit_signal: null,
        session: child,
        parent: me,
        stopped_by: me,
        task: "Reply with hello\nand stop.",
      },
    ],
    sent: [
      {
        to: { agent: "codex", id: "c-1", name: "Fix the login" },
        message: { id: 3, text: LONG, sent_at: "2026-11-19T09:03:00Z" },
      },
      {
        to: { agent: "codex", id: "c-2", name: "Fix the cache" },
        message: { id: 4, text: LONG, sent_at: "2026-11-19T09:03:01Z" },
      },
      {
        to: { agent: "codex", id: "c-3", name: "Fix the docs" },
        message: { id: 5, text: LONG, sent_at: "2026-11-19T09:03:02Z" },
      },
    ],
  };
  await open([step(2, "Reading what the sessions did")]);
  const lines = page.getByTestId("thread-delegated");
  await expect
    .poll(() => lines.elements().map((e) => e.className.match(/is-(\w+)/)?.[1]))
    .toEqual(["started", "sent", "stopped"]);
  const first = lines.elements()[0];
  expect(first.querySelector("a")?.getAttribute("href")).toBe("/sessions/codex/c-1");
  // the task on one line, whole once the line is clicked
  const task = page.elementLocator(first);
  expect(first.querySelector(".thread-line-excerpt")?.textContent).toMatch(/^Reply with hello\s+and stop\.\s*$/);
  await userEvent.click(first.querySelector(".thread-line-excerpt")!);
  await expect.element(task.getByRole("button", { name: "Hide the task" })).toBeVisible();
  expect(first.querySelector(".thread-sent-text")?.textContent).toContain("and stop.");

  // one message sent to three sessions, once, on one line
  const message = lines.elements()[1];
  const sentLine = page.elementLocator(message);
  expect(message.textContent).toMatch(/Message to\s*Fix the login\s*and 2 more/);
  expect(message.querySelector("strong")?.textContent).toBe("say goodbye");
  expect(message.getBoundingClientRect().height).toBeLessThan(30);
  await sentLine.getByRole("button", { name: "Show the message" }).click();
  expect(message.querySelectorAll("li")).toHaveLength(8);
  const recipients = [...message.querySelectorAll(".thread-sent-to a")];
  expect(recipients.map((a) => a.getAttribute("href"))).toEqual([
    "/sessions/codex/c-1",
    "/sessions/codex/c-2",
    "/sessions/codex/c-3",
  ]);
  expect(recipients[2].textContent).toContain("Fix the docs");
  await sentLine.getByRole("button", { name: "Hide the message" }).click();
  expect(message.getBoundingClientRect().height).toBeLessThan(30);

  // a message another session sent reads nothing; one this session sent does
  const reads = delegated.reads;
  const sent = (from: object) =>
    ({
      event_id: 1,
      kind: "session_message_sent",
      at: null,
      actor: null,
      subject: null,
      review_id: null,
      review: null,
      session: { agent: "codex", id: "c-1", message: { id: 4, from } },
    }) as unknown as Notice;
  core.notice(sent({ agent: "claude-code", id: "other" }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(delegated.reads).toBe(reads);
  core.notice(sent(me));
  await expect.poll(() => delegated.reads).toBe(reads + 1);
});

test("a thread draws nothing until it has loaded, whatever answers before it", async () => {
  // a session of its own: the threads opened lately are kept
  const fields = { id: "s-slow", title: "Lead the fixes" };
  rememberSessions([session(fields)]);
  sessionRuns.runs = [
    {
      id: "run-9",
      host: "h",
      agent: "claude-code",
      kind: "start",
      state: "ended",
      terminal: null,
      folder: "/work",
      started_at: "2026-11-19T09:00:00Z",
      ended_at: "2026-11-19T09:06:00Z",
      end_reason: "exited",
      exit_code: 0,
      exit_signal: null,
      session: { agent: "claude-code", id: "s-slow", agent_session: null, name: null },
    },
  ];
  delegated.answer = {
    runs: [],
    sent: [
      {
        to: { agent: "codex", id: "c-1", name: "Fix the login" },
        message: { id: 3, text: "Now say goodbye", sent_at: "2026-11-19T09:03:00Z" },
      },
    ],
  };
  let answer = () => {};
  const slow = new Promise<void>((resolve) => (answer = resolve));
  core.answer("session", async () => {
    await slow;
    return { session: session(fields), items: [], statuses: [step(2, "Reading the items")], messages: [] };
  });
  core.answer("items", { items: [] });
  await render(<Thread session={{ agent: "claude-code", id: "s-slow" }} />, {
    route: "/sessions/claude-code/s-slow",
  });
  await expect.element(heading()).toHaveTextContent("Lead the fixes");
  const timeline = document.querySelector(".thread-items")!;
  // the lines of the other sessions and the runs have been read by now
  await expect.poll(() => delegated.reads).toBeGreaterThan(0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(timeline.textContent).toBe("");

  answer();
  await expect.element(page.getByText("Reading the items").first()).toBeVisible();
  await expect.element(page.getByTestId("thread-delegated")).toBeVisible();
});

test("switching back to the summary focuses this thread's reply box", async () => {
  // another reply box earlier in the page, as a second thread has
  const other = document.createElement("div");
  other.className = "thread-footer";
  other.innerHTML = '<textarea aria-label="Another reply box"></textarea>';
  document.body.prepend(other);
  try {
    await open([]);
    const box = page.getByRole("textbox", { name: "Message to the agent" });
    await expect.element(box).toBeVisible();
    await userEvent.keyboard("{Control>}`{/Control}");
    await expect.element(page.getByRole("tab", { name: "Terminal" })).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{Control>}`{/Control}");
    await expect.element(box).toHaveFocus();
  } finally {
    other.remove();
  }
});

describe("a chat whose agent works in a repository", () => {
  const chat_repo = { repo: "acme/api", ref: "main", folder: "/code/api", kept: false };
  const notice = () => page.getByRole("region", { name: "Move this chat to a repository" });

  test("offers to move there, or to stay a chat", async () => {
    core.answer("moveChat", undefined);
    await open([], { id: "s-1", chat: true, repo: null, chat_repo });
    await expect.element(notice()).toMatchTextContent("Claude Code now works in acme/api");
    await userEvent.click(notice().getByRole("button", { name: "Move", exact: true }));
    await userEvent.click(notice().getByRole("button", { name: "Keep as a chat" }));
    await expect
      .poll(() => core.calls("moveChat"))
      .toEqual([
        ["claude-code", "s-1", "/code/api"],
        ["claude-code", "s-1", null],
      ]);
  });

  test("does not ask again once kept as a chat", async () => {
    await open([], { id: "s-1", chat: true, repo: null, chat_repo: { ...chat_repo, kept: true } });
    expect(notice().query()).toBeNull();
  });
});
