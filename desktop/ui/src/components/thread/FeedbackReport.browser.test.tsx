// An agent's feedback report at component level, against the fake core:
// the person edits it and sends it or not, a refusal keeps it open with the
// reason, and a sent report shows what was sent.
import { afterEach, describe, expect, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { Review } from "../../api/types";
import { core } from "../../testing/core";
import { cleanup, render } from "../../testing/render";
import { FeedbackReport } from "./FeedbackReport";

vi.mock("../../api/client", async (real) => (await import("../../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
  localStorage.clear();
});

function report(fields: Partial<Review> = {}): Review {
  return {
    id: "r_1",
    kind: "feedback",
    plugin: "",
    title: "pinrail ask fails with a relative path",
    status: "pending",
    requested_by: "claude-code",
    session: "s-1",
    created_at: "2026-12-14T09:00:00Z",
    payload: {
      subject: "pinrail ask fails with a relative path",
      message: "Run from /Users/me/secret-project, the file was not found.",
      kind: "problem",
      cli_version: "0.9.0",
    },
    attachments: [
      { name: "output.log", size: 120, media_type: "text/plain", sha256: "a" },
      { name: "screen.png", size: 2048, media_type: "image/png", sha256: "b" },
    ],
    ...fields,
  } as Review;
}

async function open(review: Review) {
  const onDone = vi.fn();
  await render(<FeedbackReport review={review} onDone={onDone} />);
  return onDone;
}

const message = () => page.getByRole("textbox", { name: "Message" });

describe("an agent's feedback report", () => {
  test("is sent as the person edited it, with the files they kept", async () => {
    core.answer("decide", {});
    const onDone = await open(report());
    await userEvent.clear(message());
    await userEvent.type(message(), "Run from a subfolder, the file was not found.");
    await page.getByRole("button", { name: "Remove screen.png" }).click();
    await page.getByRole("button", { name: /Send to the Pinrail team/ }).click();
    await expect
      .poll(() => core.calls("decide"))
      .toEqual([
        [
          "r_1",
          {
            subject: "pinrail ask fails with a relative path",
            message: "Run from a subfolder, the file was not found.",
            files: ["output.log"],
          },
          "",
        ],
      ]);
    expect(onDone).toHaveBeenCalled();
  });

  test("says what Pinrail adds, and fills in the reply address last used", async () => {
    localStorage.setItem("pinrail.feedback.email", "me@example.com");
    await open(report());
    await expect.element(page.getByText("Pinrail adds")).toBeVisible();
    await expect.element(page.getByText("pinrail CLI 0.9.0")).toBeVisible();
    await expect.element(page.getByRole("textbox", { name: "Reply address" })).toHaveValue("me@example.com");
  });

  test("stays open with the reason when the service refuses it", async () => {
    core.answer("decide", () => Promise.reject(new Error("The feedback was not sent: too many reports.")));
    const onDone = await open(report());
    await page.getByRole("button", { name: /Send to the Pinrail team/ }).click();
    await expect.element(page.getByText("The feedback was not sent: too many reports.")).toBeVisible();
    await expect.element(message()).toBeVisible();
    expect(onDone).not.toHaveBeenCalled();
  });

  test("Don't send closes it without sending", async () => {
    core.answer("discard", {});
    await open(report());
    await page.getByRole("button", { name: "Don't send" }).click();
    await expect.poll(() => core.calls("discard")).toEqual([["r_1", "Not sent to the Pinrail team"]]);
    expect(core.calls("decide")).toEqual([]);
  });

  test("once sent, shows what was sent", async () => {
    await open(
      report({
        status: "decided",
        decision: {
          decided_by: "tester",
          decided_at: "2026-12-14T09:05:00Z",
          data: { subject: "Edited subject", message: "Edited message", files: ["output.log"] },
        },
      } as Partial<Review>),
    );
    await expect.element(page.getByText("Edited subject")).toBeVisible();
    await expect.element(page.getByText("Edited message")).toBeVisible();
    await expect.element(page.getByText("output.log")).toBeVisible();
    await expect.element(page.getByText("screen.png")).not.toBeInTheDocument();
    await expect.element(page.getByText(/sent it to the Pinrail team/)).toBeVisible();
  });

  test("sent automatically, says so", async () => {
    await open(
      report({
        status: "decided",
        decision: {
          decided_by: "Pinrail",
          decided_at: "2026-12-14T09:00:01Z",
          data: { subject: "A subject", message: "A message", files: [], automatic: true },
        },
      } as Partial<Review>),
    );
    await expect.element(page.getByText(/sent to the Pinrail team automatically/i)).toBeVisible();
  });
});
