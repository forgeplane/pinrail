import { describe, expect, test } from "vitest";
import type { Session } from "../api/types";
import { sessionOffers } from "./sessionPicker";

const session = (
  id: string,
  name: string,
  {
    agent = "claude-code",
    attention = "idle",
    at = "2026-12-01T00:00:00Z",
    title = null as string | null,
    repo = "acme/api",
    archived = false,
    waiting = 0,
  } = {},
) =>
  ({
    agent,
    id,
    name,
    title,
    repo,
    last_at: at,
    archived_at: archived ? at : null,
    attention,
    presence: { state: attention === "working" ? "working" : "idle" },
    waiting: { questions: waiting, reviews: 0 },
  }) as unknown as Session;

describe("sessionOffers", () => {
  const sessions = [
    session("ses_old", "Calm Neon", { at: "2026-12-01T00:00:00Z" }),
    session("ses_busy", "Brave Neodymium", { attention: "working", at: "2026-12-03T00:00:00Z" }),
    session("ses_asks", "Quiet Argon", { waiting: 1, at: "2026-11-01T00:00:00Z" }),
    session("ses_gone", "Neat Neptunium", { attention: "stopped", at: "2026-12-05T00:00:00Z" }),
    session("ses_hidden", "Noble Neon", { archived: true }),
    session("ses_quiet", "Still Xenon", { attention: "unknown", at: "2026-12-02T00:00:00Z" }),
    session("ses_self", "Elegant Potassium", { agent: "codex", title: "Fix the proxy" }),
  ];
  const self = { agent: "codex", id: "ses_self" };
  const ids = (query: string) => sessionOffers(sessions, query, self).map((o) => o.session.id);

  test("lists the sessions that did not stop with nothing typed, those that need the person first", () => {
    // a session whose state is not known may still run
    expect(ids("")).toEqual(["ses_asks", "ses_busy", "ses_quiet", "ses_old"]);
  });

  test("lists at most five sessions with nothing typed", () => {
    const many = Array.from({ length: 7 }, (_, i) => session(`ses_${i}`, `Session ${i}`));
    expect(sessionOffers(many, "", null)).toHaveLength(5);
  });

  test("leaves out archived sessions and the session the message goes to", () => {
    expect(ids("Neon")).not.toContain("ses_hidden");
    expect(ids("proxy")).toEqual([]);
  });

  test("finds stopped sessions with a query, after the active ones", () => {
    expect(ids("ne")).toEqual(["ses_old", "ses_busy", "ses_gone"]);
  });

  test("narrows by the name, and marks where it matched", () => {
    const [first] = sessionOffers(sessions, "calm", self);
    expect(first.session.id).toBe("ses_old");
    expect(first.nameHits).toEqual([0, 1, 2, 3]);
  });

  test("narrows by the stage, the agent and the repository, without marks", () => {
    const others = [session("ses_a", "Calm Neon", { title: "Port the dev server", repo: "acme/web" })];
    expect(sessionOffers(others, "dev server", null).map((o) => o.nameHits)).toEqual([[]]);
    expect(sessionOffers(others, "claude", null)).toHaveLength(1);
    expect(sessionOffers(others, "acme/web", null)).toHaveLength(1);
  });
});
