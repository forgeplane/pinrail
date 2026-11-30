import { describe, expect, test } from "vitest";
import { typedBy } from "../src/picker/typing";

const key = (key: string, mods: Partial<KeyboardEventInit> = {}) => ({ key, ...mods }) as KeyboardEvent;

describe("the keys passed on to the message box after a pick", () => {
  test("are the characters typed, Backspace and Enter", () => {
    expect(typedBy(key("a"))).toEqual({ text: "a" });
    expect(typedBy(key("A", { shiftKey: true }))).toEqual({ text: "A" });
    expect(typedBy(key(" "))).toEqual({ text: " " });
    expect(typedBy(key("😀"))).toEqual({ text: "😀" });
    expect(typedBy(key("Backspace"))).toEqual({ edit: "Backspace" });
    expect(typedBy(key("Enter"))).toEqual({ edit: "Enter" });
    expect(typedBy(key("Enter", { shiftKey: true }))).toEqual({ edit: "Shift+Enter" });
  });

  test("leave shortcuts and the other keys to the page", () => {
    expect(typedBy(key("c", { metaKey: true }))).toBeNull();
    expect(typedBy(key("c", { ctrlKey: true }))).toBeNull();
    expect(typedBy(key("p", { altKey: true }))).toBeNull();
    expect(typedBy(key("ArrowLeft"))).toBeNull();
    expect(typedBy(key("Tab"))).toBeNull();
    expect(typedBy(key("Shift", { shiftKey: true }))).toBeNull();
  });
});
