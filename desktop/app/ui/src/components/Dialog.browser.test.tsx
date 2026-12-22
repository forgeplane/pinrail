// The dialog against a real browser: a press inside it closes nothing.
import { afterEach, expect, test } from "vitest";
import { cleanup, render } from "../testing/render";
import { Dialog } from "./Dialog";

afterEach(cleanup);

const pressReachesDocument = (target: Element) => {
  let heard = false;
  const listen = () => (heard = true);
  document.addEventListener("mousedown", listen);
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  document.removeEventListener("mousedown", listen);
  return heard;
};

test("a press in a dialog that stays open on the backdrop reaches the document, where the window is dragged", async () => {
  await render(
    <Dialog label="Page" closeOnBackdrop={false} onClose={() => {}}>
      <header data-tauri-drag-region>Bar</header>
    </Dialog>,
  );
  expect(pressReachesDocument(document.querySelector("[data-tauri-drag-region]")!)).toBe(true);
});

test("a press in a dialog that closes on the backdrop does not close it", async () => {
  let closed = false;
  await render(
    <Dialog label="Box" onClose={() => (closed = true)}>
      <p>Text</p>
    </Dialog>,
  );
  document.querySelector("p")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  expect(closed).toBe(false);
});
