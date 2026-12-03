// The newest entries a long thread draws first, at hook level.
import { useRef, useState, type RefObject } from "react";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "../../testing/render";
import { KeepInPlace, useNewestFirst } from "./useNewestFirst";

afterEach(() => cleanup());

test("the entries drawn are the same array from one render to the next while they do not change", async () => {
  const entries = Array.from({ length: 200 }, (_, i) => i);
  const drawn: number[][] = [];
  function Probe() {
    const timeline = useRef<HTMLDivElement>(null);
    const [, setRenders] = useState(0);
    const { shown } = useNewestFirst(entries, timeline, { all: false, thread: "a/1" });
    drawn.push(shown);
    // a timeline with no height, which draws no older entries
    return (
      <>
        <div ref={timeline} style={{ height: 0, overflow: "hidden" }} />
        <button type="button" onClick={() => setRenders((n) => n + 1)}>
          Draw again
        </button>
      </>
    );
  }
  await render(<Probe />, { bare: true });
  await userEvent.click(page.getByRole("button", { name: "Draw again" }));
  expect(drawn.length).toBeGreaterThan(1);
  expect(drawn.at(-1)).toHaveLength(60);
  expect(drawn.at(-1)).toBe(drawn.at(-2));
});

test("entries drawn above while the view still counts as following the end, but has moved up, keep it in place", async () => {
  // the view was at the end, and is scrolled up; the entries above are
  // drawn before the scroll event tells the thread it no longer follows
  const pinned = { current: true };
  const jumping = { current: false };
  function Probe() {
    const timeline = useRef<HTMLDivElement>(null);
    const [older, setOlder] = useState(0);
    const entries = [
      ...Array.from({ length: older }, (_, i) => `older ${i}`),
      ...Array.from({ length: 40 }, (_, i) => `entry ${i}`),
    ];
    return (
      <>
        <div ref={timeline} data-testid="timeline" style={{ height: 200, overflowY: "auto", overflowAnchor: "none" }}>
          {entries.map((e) => (
            <div key={e} style={{ height: 50 }}>
              {e}
            </div>
          ))}
        </div>
        <KeepInPlace
          timelineRef={timeline as RefObject<HTMLDivElement | null>}
          drawn={entries.length}
          pinned={pinned}
          jumping={jumping}
        />
        <button type="button" onClick={() => setOlder(20)}>
          Draw older
        </button>
      </>
    );
  }
  await render(<Probe />, { bare: true });
  const timeline = document.querySelector<HTMLElement>("[data-testid=timeline]")!;
  timeline.scrollTop = 500;
  const seen = page.getByText("entry 10", { exact: true }).element();
  const at = seen.getBoundingClientRect().top;
  await userEvent.click(page.getByRole("button", { name: "Draw older" }));
  await expect.poll(() => document.querySelectorAll("[data-testid=timeline] > div").length).toBe(60);
  expect(Math.abs(seen.getBoundingClientRect().top - at)).toBeLessThan(2);
});
