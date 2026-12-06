// A list of sessions kept current by live notices, against the fake core.
import { afterEach, expect, test, vi } from "vitest";
import type { Notice, Session } from "../api/types";
import { core } from "../testing/core";
import { session } from "../testing/items";
import { cleanup, render } from "../testing/render";
import { useSessionList } from "./useSessionList";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const notice = (kind: string, about: object): Notice =>
  ({ event_id: 1, kind, at: null, actor: null, subject: null, review_id: null, review: null, session: about }) as never;
const presence = (state: string, attention: string) => ({ state, attention, updated_at: "2026-12-01T10:00:00Z" });

/** Shows the list the hook keeps, and returns it as last drawn. */
async function listed(sessions: Session[], parent?: string) {
  const kept = { sessions, total: sessions.length };
  let answer: (() => void) | null = null;
  // a read waits for the test to answer it, while `hold` is set
  const state = { hold: false };
  core.answer("sessions", () =>
    state.hold ? new Promise((resolve) => (answer = () => resolve(structuredClone(kept)))) : structuredClone(kept),
  );
  let shown: Session[] | null = null;
  function Probe() {
    shown = useSessionList(200, false, null, undefined, parent);
    return null;
  }
  await render(<Probe />);
  await expect.poll(() => shown).not.toBeNull();
  return { kept, state, shown: () => shown!, answer: () => answer?.() };
}

test("a presence shows on its row from the notice, without reading the list again", async () => {
  const list = await listed([session({ id: "s-1" }), session({ id: "s-2" })]);
  const reads = core.calls("sessions").length;
  const other = list.shown()[1];
  core.notice(
    notice("session_presence", { agent: "claude-code", id: "s-1", presence: presence("working", "working") }),
  );
  await expect.poll(() => list.shown()[0].attention).toBe("working");
  expect(list.shown()[0].presence?.state).toBe("working");
  // the other row is the same object, which is not drawn again
  expect(list.shown()[1]).toBe(other);
  expect(core.calls("sessions")).toHaveLength(reads);
});

test("notices that come while a read runs are read once after it, and leave the list as the core has it", async () => {
  const list = await listed([session({ id: "s-1" })]);
  const reads = core.calls("sessions").length;
  list.state.hold = true;
  core.notice(notice("session_status", { agent: "claude-code", id: "s-1", status: { id: 1 } }));
  await expect.poll(() => core.calls("sessions").length).toBe(reads + 1);
  // a new session, and the first renamed, while it runs
  list.kept.sessions = [session({ id: "s-1", name: "Renamed" }), session({ id: "s-2" })];
  for (let i = 0; i < 5; i++)
    core.notice(notice("session_renamed", { agent: "claude-code", id: "s-1", name: "Renamed" }));
  core.notice(notice("run_started", {}));
  list.state.hold = false;
  list.answer();
  await expect.poll(() => list.shown().map((s) => s.name ?? null)).toEqual(["Renamed", null]);
  expect(core.calls("sessions")).toHaveLength(reads + 2);
});

test("the sessions one session started are read again only for a notice about one of them or a new run", async () => {
  const list = await listed([session({ id: "c-1" })], "claude-code/p");
  expect(core.calls("sessions")[0]).toEqual([expect.objectContaining({ parent: "claude-code/p" })]);
  const reads = core.calls("sessions").length;
  // another session's changes read nothing
  core.notice(notice("session_status", { agent: "claude-code", id: "other", status: { id: 1 } }));
  core.notice(
    notice("session_presence", { agent: "claude-code", id: "other", presence: presence("working", "working") }),
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(core.calls("sessions")).toHaveLength(reads);
  // its own presence shows at once, and a status of its own reads it again
  core.notice(
    notice("session_presence", { agent: "claude-code", id: "c-1", presence: presence("working", "working") }),
  );
  await expect.poll(() => list.shown()[0].attention).toBe("working");
  core.notice(notice("session_status", { agent: "claude-code", id: "c-1", status: { id: 1 } }));
  await expect.poll(() => core.calls("sessions").length).toBe(reads + 1);
  // a new run may be one it started
  core.notice(notice("run_started", {}));
  await expect.poll(() => core.calls("sessions").length).toBe(reads + 2);
});
