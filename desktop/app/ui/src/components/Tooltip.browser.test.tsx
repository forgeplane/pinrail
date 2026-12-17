import { afterEach, expect, test } from "vitest";
import { page } from "vitest/browser";
import { cleanup, render } from "../testing/render";
import { Tooltip } from "./Tooltip";

afterEach(cleanup);

const options = (
  <Tooltip label="Grouping, ordering and filters">
    <button type="button">Options</button>
  </Tooltip>
);

test("a click on the button shows no tooltip, even where the click focuses it", async () => {
  await render(options, { bare: true });
  const button = page.getByRole("button", { name: "Options" });
  // Chromium and WebKit on Linux focus a button when it is clicked
  await button.click();
  // longer than the hover delay, with the pointer still on the button
  await new Promise((r) => setTimeout(r, 600));
  expect(page.getByRole("tooltip").elements()).toHaveLength(0);
});

test("the tooltip shows at once when the button is focused without a click", async () => {
  await render(options, { bare: true });
  (page.getByRole("button", { name: "Options" }).element() as HTMLElement).focus();
  await expect.element(page.getByRole("tooltip")).toHaveTextContent("Grouping, ordering and filters");
});
