// The keys of a list with a side panel whose open item is in the address,
// in the app's own engine, which limits how often the address may change.
import { createRoot, type Root } from "react-dom/client";
import { HashRouter } from "react-router";
import { afterEach, expect, test } from "vitest";
import { inAct } from "../testing/render";
import { useListKeys } from "./useListKeys";
import { useUrlParams } from "./url";

const ITEMS = Array.from({ length: 500 }, (_, i) => `item-${i}`);

const errors: string[] = [];
const onError = (event: ErrorEvent) => {
  errors.push(event.message);
  event.preventDefault();
};

let root: Root | null = null;

afterEach(async () => {
  await inAct(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
  window.removeEventListener("error", onError);
  errors.length = 0;
  window.location.hash = "";
});

function List() {
  const [params, updateParams] = useUrlParams();
  useListKeys({
    items: ITEMS,
    keyOf: (item) => item,
    openKey: params.get("open"),
    onOpen: () => {},
    onWalk: (item) => updateParams((next) => next.set("open", item), { replace: true }),
    rowOf: () => null,
  });
  return <p data-testid="open">{params.get("open")}</p>;
}

const opened = () => Number(document.querySelector("[data-testid=open]")?.textContent?.replace("item-", ""));
const press = (repeat = false) =>
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "j", repeat, bubbles: true, cancelable: true }));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("holding J walks the list without passing the browser's limit on address changes", async () => {
  window.addEventListener("error", onError);
  window.location.hash = "#/?open=item-0";
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  // the router that keeps the page in the window's address, as in the app
  await inAct(() =>
    root!.render(
      <HashRouter>
        <List />
      </HashRouter>,
    ),
  );
  press();
  // a key held for three seconds, at a fast repeat rate
  for (const start = performance.now(); performance.now() - start < 3000;) {
    await pause(15);
    press(true);
  }
  await pause(50);
  expect(errors).toEqual([]);
  expect(opened()).toBeGreaterThan(5);
  // a press of its own always moves, however soon it comes
  const before = opened();
  press();
  await expect.poll(opened).toBe(before + 1);
});
