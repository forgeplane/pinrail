// Where a What's new card's button leads.
import { afterEach, expect, test, vi } from "vitest";
import { page } from "vitest/browser";
import { core } from "../testing/core";
import { cleanup, render } from "../testing/render";
import { useWhatsNew } from "./useWhatsNew";

vi.mock("../api/client", async (real) => (await import("../testing/core")).fakeClient(await real()));
const native = vi.hoisted(() => ({ openExternal: vi.fn() }));
vi.mock("../lib/native", async (original) => ({ ...(await original<object>()), ...native }));

afterEach(() => {
  cleanup();
  core.reset();
});

function Card() {
  const { openFromWhatsNew } = useWhatsNew({ onSettings: () => {} });
  return (
    <button onClick={() => openFromWhatsNew({ label: "Get the extension", url: "https://pinrail.dev/browser" })}>
      Get the extension
    </button>
  );
}

test("a card's button with a web address opens it in the browser", async () => {
  await render(<Card />, { route: "/" });
  await page.getByRole("button", { name: "Get the extension" }).click();
  expect(native.openExternal).toHaveBeenCalledWith("https://pinrail.dev/browser");
});
