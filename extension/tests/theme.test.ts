import { describe, expect, it } from "vitest";
import { nextTheme, resolveTheme } from "../src/shared/theme";

describe("theme", () => {
  it("takes the person's choice, or the system's appearance", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("moves the toggle from the system's appearance to light, dark and back", () => {
    expect([nextTheme("system"), nextTheme("light"), nextTheme("dark")]).toEqual(["light", "dark", "system"]);
  });
});
