import { describe, expect, test } from "vitest";
import { age, generatedBeside, sessionLabel, stageBeside, waitingOn } from "./sessionNames";

const now = Date.parse("2026-09-28T12:00:00Z");
const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

describe("a session's names", () => {
  const session = { agent: "codex", name: null, generated_name: "Happy Hydrogen", title: null };

  test("are the person's name, else the stage, else the generated name, else the agent", () => {
    expect(sessionLabel({ ...session, name: "Mine", title: "Fix the build" })).toBe("Mine");
    expect(sessionLabel({ ...session, title: "Fix the build" })).toBe("Fix the build");
    expect(sessionLabel(session)).toBe("Happy Hydrogen");
    expect(sessionLabel({ ...session, generated_name: null })).toBe("codex");
  });

  test("show the stage and the generated name beside a label that is another name", () => {
    const named = { ...session, name: "Mine", title: "Fix the build" };
    expect(stageBeside(named)).toBe("Fix the build");
    expect(generatedBeside(named)).toBe("Happy Hydrogen");
    expect(stageBeside({ ...session, title: "Fix the build" })).toBeNull();
    expect(generatedBeside(session)).toBeNull();
  });
});

test("counts the questions and reviews that wait on the person", () => {
  expect(waitingOn({ waiting: { questions: 2, reviews: 1 } })).toBe(3);
});

describe("age", () => {
  test("is said in the largest whole unit, up to days", () => {
    expect(age(ago(0), now)).toBe("0s");
    expect(age(ago(59), now)).toBe("59s");
    expect(age(ago(60), now)).toBe("1m");
    expect(age(ago(59 * 60 + 59), now)).toBe("59m");
    expect(age(ago(60 * 60), now)).toBe("1h");
    expect(age(ago(47 * 3600), now)).toBe("47h");
    expect(age(ago(48 * 3600), now)).toBe("2d");
  });

  test("of a moment still to come is 0s, and of nothing is empty", () => {
    expect(age(ago(-30), now)).toBe("0s");
    expect(age(null, now)).toBe("");
    expect(age(undefined, now)).toBe("");
  });
});
