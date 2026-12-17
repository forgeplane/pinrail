// Picks in a message's text, shown as pills.
import { pickTag } from "@pinrail/client";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import { PickText, pickPillElement } from "./PickPill";

let root: Root | undefined;

const flag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
/** Runs `work` in act(), with the flag act() needs set only meanwhile. */
async function inAct(work: () => unknown) {
  flag.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => work());
  } finally {
    flag.IS_REACT_ACT_ENVIRONMENT = false;
  }
}

async function render(ui: ReactNode) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  await inAct(() => root!.render(ui));
}

afterEach(async () => {
  await inAct(() => root?.unmount());
  document.body.replaceChildren();
});

const save = { number: 1, label: "button.save", selector: "form > button.save" };

test("shows each pick as a pill with its number and label, and the text between them", async () => {
  await render(
    <PickText
      text={`Fix ${pickTag(save)} please`}
      renderText={(part, key) => (
        <em key={key} data-testid="text">
          {part}
        </em>
      )}
    />,
  );
  const pill = page.getByLabelText("Pick 1: button.save");
  await expect.element(pill).toHaveTextContent("1button.save");
  expect([...document.querySelectorAll("[data-testid=text]")].map((e) => e.textContent)).toEqual(["Fix ", " please"]);
  await userEvent.hover(pill);
  await expect.element(page.getByRole("tooltip")).toHaveTextContent("form > button.save");
});

test("a pill for a message box is the same pill, with its selector as its title", () => {
  const pill = pickPillElement(save);
  expect(pill.className).toBe("pick-pill");
  expect(pill.getAttribute("aria-label")).toBe("Pick 1: button.save");
  expect(pill.title).toBe("form > button.save");
  expect(pill.dataset.pill).toBe("1");
});
