import { describe, expect, it } from "vitest";
import { answersOf } from "../src/panel/QuestionCard";

describe("answersOf", () => {
  const questions = [
    { id: "q1", question: "Where?", answer: "choice" as const, choices: ["staging", "production"] },
    { id: "q2", question: "Ship it?", answer: "yes-no" as const },
    { id: "q3", question: "Name?", answer: "text" as const },
    { id: "q4", question: "Which?", answer: "choices" as const, choices: ["a", "b"] },
  ];

  it("sends what the person gave, and a blank question as unanswered", () => {
    expect(answersOf(questions, { q1: { choice: "staging" }, q2: { yes: false }, q3: { text: "  " } })).toEqual([
      { id: "q1", choice: "staging" },
      { id: "q2", yes: false },
      { id: "q3", unanswered: true },
      { id: "q4", unanswered: true },
    ]);
  });

  it("sends several choices and trimmed text", () => {
    expect(answersOf(questions.slice(2), { q3: { text: " Lumen " }, q4: { choices: ["a", "b"] } })).toEqual([
      { id: "q3", text: "Lumen" },
      { id: "q4", choices: ["a", "b"] },
    ]);
  });
});
