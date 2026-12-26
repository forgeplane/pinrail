// The periodic table of sessions against the fake core: what it asks the
// core for as the pointer moves over the elements.
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { Element } from "../api/types";
import { core } from "../testing/core";
import { cleanup, inAct, render } from "../testing/render";
import { PeriodicTable } from "./PeriodicTable";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));

afterEach(() => {
  cleanup();
  core.reset();
});

const element = (number: number): Element => ({
  number,
  symbol: `E${number}`,
  name: `Element${number}`,
  category: "noble gas",
  rarity: "common",
  row: 1,
  column: number,
  description: "",
  sessions: 1,
});

test("the sessions of an element load once the pointer rests on it, and once only", async () => {
  core.answer("elements", { elements: [1, 2, 3, 4, 5].map(element) });
  core.answer("sessions", { sessions: [] });
  await render(<PeriodicTable changed={0} />);
  const cell = (n: number) => page.getByRole("button", { name: `Element${n}, 1 session` });
  await expect.element(cell(1)).toBeVisible();
  // the test alone moves the time: userEvent.hover() moves fake timers on
  // while it runs, so the event is sent by hand
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    // in act(), which runs the effect that starts the element's timer
    // before the time moves on, however busy the browser is
    const point = async (n: number, rest: number) => {
      await inAct(() =>
        cell(n)
          .element()
          .dispatchEvent(new MouseEvent("mouseover", { bubbles: true })),
      );
      vi.advanceTimersByTime(rest);
    };
    // passing over the elements asks for nothing
    for (const n of [1, 2, 3, 4]) await point(n, 100);
    await point(5, 150);
    expect(core.calls("sessions")).toHaveLength(1);
    expect(core.calls("sessions")[0]).toEqual([expect.objectContaining({ element: "5" })]);
    // and an element pointed at again is not asked for again
    await point(1, 150);
    expect(core.calls("sessions")).toHaveLength(2);
    await point(5, 300);
    expect(core.calls("sessions")).toHaveLength(2);
  } finally {
    vi.useRealTimers();
  }
});
