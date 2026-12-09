// Key name, modifier and chord definitions for CDP Input.dispatchKeyEvent.
// Pure and Chrome-free so it is tested directly in Vitest.

export type KeySpec = {
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  text?: string;
  shifted?: boolean;
};

export const MODIFIER_ALT = 1;
export const MODIFIER_CONTROL = 2;
export const MODIFIER_META = 4;
export const MODIFIER_SHIFT = 8;

type ModifierName = "Alt" | "Control" | "Meta" | "Shift";

const MODIFIER_MAP: Record<string, { name: ModifierName; bit: number; spec: KeySpec }> = {
  alt: { name: "Alt", bit: MODIFIER_ALT, spec: { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18 } },
  opt: { name: "Alt", bit: MODIFIER_ALT, spec: { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18 } },
  option: { name: "Alt", bit: MODIFIER_ALT, spec: { key: "Alt", code: "AltLeft", windowsVirtualKeyCode: 18 } },
  control: {
    name: "Control",
    bit: MODIFIER_CONTROL,
    spec: { key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 },
  },
  ctrl: {
    name: "Control",
    bit: MODIFIER_CONTROL,
    spec: { key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17 },
  },
  meta: { name: "Meta", bit: MODIFIER_META, spec: { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91 } },
  cmd: { name: "Meta", bit: MODIFIER_META, spec: { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91 } },
  command: { name: "Meta", bit: MODIFIER_META, spec: { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91 } },
  super: { name: "Meta", bit: MODIFIER_META, spec: { key: "Meta", code: "MetaLeft", windowsVirtualKeyCode: 91 } },
  shift: { name: "Shift", bit: MODIFIER_SHIFT, spec: { key: "Shift", code: "ShiftLeft", windowsVirtualKeyCode: 16 } },
};

const NAMED_KEYS: Record<string, KeySpec> = {
  enter: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  return: { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 },
  backspace: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  bs: { key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 },
  delete: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  del: { key: "Delete", code: "Delete", windowsVirtualKeyCode: 46 },
  escape: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  esc: { key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 },
  space: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  spacebar: { key: " ", code: "Space", windowsVirtualKeyCode: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  up: { key: "ArrowUp", code: "ArrowUp", windowsVirtualKeyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  down: { key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  left: { key: "ArrowLeft", code: "ArrowLeft", windowsVirtualKeyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  right: { key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 },
  home: { key: "Home", code: "Home", windowsVirtualKeyCode: 36 },
  end: { key: "End", code: "End", windowsVirtualKeyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", windowsVirtualKeyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34 },
  insert: { key: "Insert", code: "Insert", windowsVirtualKeyCode: 45 },
  f1: { key: "F1", code: "F1", windowsVirtualKeyCode: 112 },
  f2: { key: "F2", code: "F2", windowsVirtualKeyCode: 113 },
  f3: { key: "F3", code: "F3", windowsVirtualKeyCode: 114 },
  f4: { key: "F4", code: "F4", windowsVirtualKeyCode: 115 },
  f5: { key: "F5", code: "F5", windowsVirtualKeyCode: 116 },
  f6: { key: "F6", code: "F6", windowsVirtualKeyCode: 117 },
  f7: { key: "F7", code: "F7", windowsVirtualKeyCode: 118 },
  f8: { key: "F8", code: "F8", windowsVirtualKeyCode: 119 },
  f9: { key: "F9", code: "F9", windowsVirtualKeyCode: 120 },
  f10: { key: "F10", code: "F10", windowsVirtualKeyCode: 121 },
  f11: { key: "F11", code: "F11", windowsVirtualKeyCode: 122 },
  f12: { key: "F12", code: "F12", windowsVirtualKeyCode: 123 },
};

const PUNCTUATION: Record<string, { code: string; vk: number; shifted?: boolean }> = {
  " ": { code: "Space", vk: 32 },
  "`": { code: "Backquote", vk: 192 },
  "~": { code: "Backquote", vk: 192, shifted: true },
  "!": { code: "Digit1", vk: 49, shifted: true },
  "@": { code: "Digit2", vk: 50, shifted: true },
  "#": { code: "Digit3", vk: 51, shifted: true },
  $: { code: "Digit4", vk: 52, shifted: true },
  "%": { code: "Digit5", vk: 53, shifted: true },
  "^": { code: "Digit6", vk: 54, shifted: true },
  "&": { code: "Digit7", vk: 55, shifted: true },
  "*": { code: "Digit8", vk: 56, shifted: true },
  "(": { code: "Digit9", vk: 57, shifted: true },
  ")": { code: "Digit0", vk: 48, shifted: true },
  "-": { code: "Minus", vk: 189 },
  _: { code: "Minus", vk: 189, shifted: true },
  "=": { code: "Equal", vk: 187 },
  "+": { code: "Equal", vk: 187, shifted: true },
  "[": { code: "BracketLeft", vk: 219 },
  "{": { code: "BracketLeft", vk: 219, shifted: true },
  "]": { code: "BracketRight", vk: 221 },
  "}": { code: "BracketRight", vk: 221, shifted: true },
  "\\": { code: "Backslash", vk: 220 },
  "|": { code: "Backslash", vk: 220, shifted: true },
  ";": { code: "Semicolon", vk: 186 },
  ":": { code: "Semicolon", vk: 186, shifted: true },
  "'": { code: "Quote", vk: 222 },
  '"': { code: "Quote", vk: 222, shifted: true },
  ",": { code: "Comma", vk: 188 },
  "<": { code: "Comma", vk: 188, shifted: true },
  ".": { code: "Period", vk: 190 },
  ">": { code: "Period", vk: 190, shifted: true },
  "/": { code: "Slash", vk: 191 },
  "?": { code: "Slash", vk: 191, shifted: true },
};

/** Maps a single ASCII character or newline to its CDP key definition, or null for non-ASCII characters. */
export function charKeyDefinition(ch: string): KeySpec | null {
  if (ch === "\n" || ch === "\r") return NAMED_KEYS.enter;
  if (ch === "\t") return NAMED_KEYS.tab;
  if (ch.length !== 1) return null;
  const code = ch.charCodeAt(0);
  if (code >= 97 && code <= 122) {
    const upper = ch.toUpperCase();
    return { key: ch, code: `Key${upper}`, windowsVirtualKeyCode: upper.charCodeAt(0), text: ch };
  }
  if (code >= 65 && code <= 90) {
    return { key: ch, code: `Key${ch}`, windowsVirtualKeyCode: code, text: ch, shifted: true };
  }
  if (code >= 48 && code <= 57) {
    return { key: ch, code: `Digit${ch}`, windowsVirtualKeyCode: code, text: ch };
  }
  const punct = PUNCTUATION[ch];
  if (punct) {
    return {
      key: ch,
      code: punct.code,
      windowsVirtualKeyCode: punct.vk,
      text: ch,
      ...(punct.shifted ? { shifted: true } : {}),
    };
  }
  return null;
}

/** Parses modifier names (string or array, comma-separated) into a CDP bitmask. */
export function parseModifiers(
  raw: unknown,
): { ok: true; mask: number; specs: KeySpec[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, mask: 0, specs: [] };
  const parts = (Array.isArray(raw) ? raw : [raw])
    .flatMap((v) => String(v).split(","))
    .map((v) => v.trim())
    .filter(Boolean);
  let mask = 0;
  const seen = new Set<ModifierName>();
  const specs: KeySpec[] = [];
  for (const part of parts) {
    const found = MODIFIER_MAP[part.toLowerCase()];
    if (!found) {
      return {
        ok: false,
        error: `Unknown modifier ${JSON.stringify(part)}: use Alt, Control, Meta or Shift.`,
      };
    }
    if (!seen.has(found.name)) {
      seen.add(found.name);
      mask |= found.bit;
      specs.push(found.spec);
    }
  }
  return { ok: true, mask, specs };
}

export type ParsedChord = {
  modifiers: number;
  modifierKeys: KeySpec[];
  key: KeySpec;
};

/** Splits a key chord like `Control+Shift+a` or `Shift++` into modifier parts and the final key token. */
function splitChord(chord: string): string[] {
  const trimmed = chord.trim();
  if (!trimmed) return [];
  if (trimmed === "+") return ["+"];
  const parts: string[] = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "+") {
      if (current === "" && i === trimmed.length - 1) {
        // trailing literal `+`, as in `Shift++`
        parts.push("+");
      } else {
        if (current) parts.push(current);
        current = "";
        if (i === trimmed.length - 1) parts.push("+");
      }
    } else {
      current += ch;
    }
  }
  if (current) parts.push(current);
  return parts;
}

/** Parses a key or chord such as `Enter`, `Escape`, `Shift+Tab`, `Control+a`, `Meta+k`. */
export function parseKeyChord(raw: string): { ok: true; chord: ParsedChord } | { ok: false; error: string } {
  if (raw === " ") {
    return { ok: true, chord: { modifiers: 0, modifierKeys: [], key: NAMED_KEYS.space } };
  }
  const parts = splitChord(raw);
  if (parts.length === 0) {
    return { ok: false, error: "Name the key to press, such as Enter, Escape or Control+a." };
  }
  const keyToken = parts[parts.length - 1];
  const modTokens = parts.slice(0, -1);

  let modifiers = 0;
  const seen = new Set<ModifierName>();
  const modifierKeys: KeySpec[] = [];
  for (const mod of modTokens) {
    const found = MODIFIER_MAP[mod.toLowerCase()];
    if (!found) {
      return {
        ok: false,
        error: `Unknown modifier ${JSON.stringify(mod)} in ${JSON.stringify(raw)}: use Alt, Control, Meta or Shift.`,
      };
    }
    if (!seen.has(found.name)) {
      seen.add(found.name);
      modifiers |= found.bit;
      modifierKeys.push(found.spec);
    }
  }

  const lowerKey = keyToken.toLowerCase();
  const named = NAMED_KEYS[lowerKey] ?? MODIFIER_MAP[lowerKey]?.spec;
  let keySpec: KeySpec | null = named ? { ...named } : charKeyDefinition(keyToken);
  if (!keySpec) {
    if (keyToken.length === 1) {
      keySpec = { key: keyToken, code: "", windowsVirtualKeyCode: 0, text: keyToken };
    } else {
      return {
        ok: false,
        error: `Unknown key ${JSON.stringify(keyToken)} in ${JSON.stringify(raw)}.`,
      };
    }
  }

  if (keySpec.shifted && !seen.has("Shift")) {
    modifiers |= MODIFIER_SHIFT;
  }

  // Shortcut chords with Alt/Control/Meta should not insert text on keyDown.
  const hasShortcutModifier = (modifiers & (MODIFIER_ALT | MODIFIER_CONTROL | MODIFIER_META)) !== 0;
  if (hasShortcutModifier && keySpec.text !== undefined) {
    const { text: _omit, ...withoutText } = keySpec;
    keySpec = withoutText;
  } else if ((modifiers & MODIFIER_SHIFT) !== 0 && keySpec.key.length === 1 && /^[a-z]$/.test(keySpec.key)) {
    const upper = keySpec.key.toUpperCase();
    keySpec = { ...keySpec, key: upper, text: upper };
  }

  return { ok: true, chord: { modifiers, modifierKeys, key: keySpec } };
}
