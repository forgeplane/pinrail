// The newest entries a long thread draws first, at hook level.
import { useRef, useState } from "react";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { cleanup, render } from "../../testing/render";
import { useNewestFirst } from "./useNewestFirst";

afterEach(() => cleanup());

test("the entries drawn are the same array from one render to the next while they do not change", async () => {
  const entries = Array.from({ length: 200 }, (_, i) => i);
  const drawn: number[][] = [];
  function Probe() {
    const timeline = useRef<HTMLDivElement>(null);
    const pinned = useRef(true);
    const [, setRenders] = useState(0);
    const { shown } = useNewestFirst(entries, timeline, { all: false, thread: "a/1", pinned });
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
