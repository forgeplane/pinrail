import { describe, expect, it } from "vitest";
import {
  charKeyDefinition,
  MODIFIER_ALT,
  MODIFIER_CONTROL,
  MODIFIER_META,
  MODIFIER_SHIFT,
  parseKeyChord,
  parseModifiers,
} from "../src/shared/keys";

describe("parseModifiers", () => {
  it("accepts comma-separated and array modifier aliases", () => {
    expect(parseModifiers(undefined)).toEqual({ ok: true, mask: 0, specs: [] });
    const parsed = parseModifiers(["Ctrl,Shift", "Option"]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.mask).toBe(MODIFIER_CONTROL | MODIFIER_SHIFT | MODIFIER_ALT);
      expect(parsed.specs.map((s) => s.key)).toEqual(["Control", "Shift", "Alt"]);
    }
  });

  it("rejects unknown modifier names", () => {
    expect(parseModifiers("Hyper")).toEqual({
      ok: false,
      error: 'Unknown modifier "Hyper": use Alt, Control, Meta or Shift.',
    });
  });
});

describe("parseKeyChord", () => {
  it("parses named keys, aliases and printable characters", () => {
    const enter = parseKeyChord("Enter");
    expect(enter).toEqual({
      ok: true,
      chord: {
        modifiers: 0,
        modifierKeys: [],
        key: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
      },
    });

    const esc = parseKeyChord("esc");
    expect(esc.ok).toBe(true);
    if (esc.ok) expect(esc.chord.key).toMatchObject({ key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });

    const space = parseKeyChord(" ");
    expect(space.ok).toBe(true);
    if (space.ok) expect(space.chord.key).toMatchObject({ key: " ", code: "Space", text: " " });
  });

  it("omits text on shortcut chords with Ctrl/Meta/Alt and uppercases Shift+letter", () => {
    const ctrlA = parseKeyChord("Control+a");
    expect(ctrlA.ok).toBe(true);
    if (ctrlA.ok) {
      expect(ctrlA.chord.modifiers).toBe(MODIFIER_CONTROL);
      expect(ctrlA.chord.key.code).toBe("KeyA");
      expect(ctrlA.chord.key.text).toBeUndefined();
    }

    const cmdK = parseKeyChord("Cmd+k");
    expect(cmdK.ok).toBe(true);
    if (cmdK.ok) {
      expect(cmdK.chord.modifiers).toBe(MODIFIER_META);
      expect(cmdK.chord.key.text).toBeUndefined();
    }

    const shiftA = parseKeyChord("Shift+a");
    expect(shiftA.ok).toBe(true);
    if (shiftA.ok) {
      expect(shiftA.chord.modifiers).toBe(MODIFIER_SHIFT);
      expect(shiftA.chord.key).toMatchObject({ key: "A", code: "KeyA", text: "A" });
    }

    const plus = parseKeyChord("Shift++");
    expect(plus.ok).toBe(true);
    if (plus.ok) {
      expect(plus.chord.modifiers).toBe(MODIFIER_SHIFT);
      expect(plus.chord.key).toMatchObject({ key: "+", code: "Equal", text: "+" });
    }
  });

  it("rejects empty or unknown keys", () => {
    expect(parseKeyChord("").ok).toBe(false);
    expect(parseKeyChord("Control+Banana")).toEqual({
      ok: false,
      error: 'Unknown key "Banana" in "Control+Banana".',
    });
  });
});

describe("charKeyDefinition", () => {
  it("maps ASCII letters, digits, punctuation and newlines, returning null for non-ASCII", () => {
    expect(charKeyDefinition("a")).toMatchObject({ key: "a", code: "KeyA", windowsVirtualKeyCode: 65, text: "a" });
    expect(charKeyDefinition("Z")).toMatchObject({
      key: "Z",
      code: "KeyZ",
      windowsVirtualKeyCode: 90,
      text: "Z",
      shifted: true,
    });
    expect(charKeyDefinition("7")).toMatchObject({ key: "7", code: "Digit7", windowsVirtualKeyCode: 55 });
    expect(charKeyDefinition("\n")).toMatchObject({ key: "Enter", code: "Enter", text: "\r" });
    expect(charKeyDefinition("é")).toBeNull();
    expect(charKeyDefinition("😀")).toBeNull();
  });
});
