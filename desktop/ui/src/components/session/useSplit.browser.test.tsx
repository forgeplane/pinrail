// The split between a session's summary and its terminal: a drag of its
// divider the system cancels, and a split with no height.
import { useEffect } from "react";
import { afterEach, expect, test } from "vitest";
import { cleanup, render } from "../../testing/render";
import { useSplit } from "./useSplit";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

/** The share the split shows, as it last drew. */
const seen = { share: 0 };
function Split({ height }: { height: number }) {
  const { share, rows, divider } = useSplit();
  useEffect(() => {
    seen.share = share;
  });
  return (
    <div data-testid="split" style={{ height, display: "grid", gridTemplateRows: rows }}>
      <div />
      <div data-testid="divider" {...divider} />
      <div />
    </div>
  );
}

const fire = (target: EventTarget, type: string, clientY: number) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, clientY, isPrimary: true }));
const top = () => document.querySelector<HTMLElement>("[data-testid=split]")!.getBoundingClientRect().top;
const divider = () => document.querySelector<HTMLElement>("[data-testid=divider]")!;
const resizing = () => document.body.classList.contains("is-resizing");

test("a drag the system cancels leaves the split where it was dragged, kept, and moves nothing after", async () => {
  await render(<Split height={400} />, { bare: true });
  expect(seen.share).toBe(0.5);
  fire(divider(), "pointerdown", top() + 200);
  expect(resizing()).toBe(true);
  fire(window, "pointermove", top() + 120);
  await expect.poll(() => seen.share).toBe(0.3);
  fire(window, "pointercancel", 0);
  expect(resizing()).toBe(false);
  expect(localStorage.getItem("pinrail:split-summary")).toBe("0.300");
  // the drag is over
  fire(window, "pointermove", top() + 300);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(seen.share).toBe(0.3);
});

test("a split with no height ignores a drag", async () => {
  await render(<Split height={0} />, { bare: true });
  fire(divider(), "pointerdown", top());
  expect(resizing()).toBe(false);
  fire(window, "pointermove", top() + 10);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(seen.share).toBe(0.5);
});
