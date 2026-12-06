import { describe, expect, test } from "vitest";
import type { Review } from "../api/types";
import { reviewOffers, withReviewHint } from "./reviewPicker";

const review = (
  id: string,
  title: string,
  { plugin = "code-review", repo = "acme/api", at = "2026-11-01T00:00:00Z", by = "claude-code", kind = "review" } = {},
) => ({ id, title, plugin, kind, origin: { repo }, created_at: at, requested_by: by }) as unknown as Review;

describe("reviewOffers", () => {
  const reviews = [
    review("r_code", "Login change", { at: "2026-11-05T00:00:00Z" }),
    review("r_spec", "Login spec", { plugin: "markdown", repo: "other/app", at: "2026-10-01T00:00:00Z" }),
    review("r_mine", "Login redesign", { plugin: "canvas", at: "2026-10-20T00:00:00Z" }),
    review("r_theirs", "Login flow", { plugin: "canvas", repo: "other/app", at: "2026-11-09T00:00:00Z" }),
    review("r_q", "Which login?", { plugin: "", kind: "question" }),
  ];
  const ids = (query: string, repo: string | null) => reviewOffers(reviews, query, repo).map((o) => o.review.id);

  test("lists the Markdown reviews first, then those of the repository, the newest first", () => {
    expect(ids("", "acme/api")).toEqual(["r_spec", "r_code", "r_mine", "r_theirs"]);
    expect(ids("", null)).toEqual(["r_spec", "r_theirs", "r_code", "r_mine"]);
  });

  test("leaves out questions", () => {
    expect(ids("which", null)).toEqual([]);
  });

  test("narrows by the title, and marks where it matched", () => {
    expect(ids("redes", "acme/api")).toEqual(["r_mine"]);
    expect(reviewOffers(reviews, "redes", null)[0].titleHits).toEqual([6, 7, 8, 9, 10]);
  });

  test("narrows by the plugin's or the agent's name", () => {
    expect(ids("canvas", "acme/api")).toEqual(["r_mine", "r_theirs"]);
    const byCodex = [...reviews, review("r_codex", "Rename", { by: "codex" })];
    expect(reviewOffers(byCodex, "codex", null).map((o) => o.review.id)).toEqual(["r_codex"]);
  });
});

describe("withReviewHint", () => {
  test("tells the agent how to read a review the message names, once", () => {
    const hinted = withReviewHint("See r_01M95JC1DSDFWZSDR00000004T ");
    expect(hinted).toBe("See r_01M95JC1DSDFWZSDR00000004T\n\nTo read a review named here, run `pinrail show <id>`.");
    expect(withReviewHint(hinted)).toBe(hinted);
  });

  test("leaves a message that names no review as it is", () => {
    expect(withReviewHint("Fix PIN-4")).toBe("Fix PIN-4");
  });
});
