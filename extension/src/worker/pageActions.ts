// What the actions do in the page itself. Each function runs there by
// itself: the debugger calls it on the element, and
// `scripting.executeScript` calls it in the extension's own world, where
// the element is kept as `pinrailElement`.

export type BoxInfo = {
  visible: boolean;
  disabled: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  tag: string;
  text: string;
  inputType: string | null;
};

export type Chosen =
  | { ok: true; selected: { value: string; label: string; index: number }[] }
  | { ok: false; kind: "invalid" | "not_found"; message: string };

/** Scrolls the element into the middle of the screen, and measures it there. */
export function measureBox(this: unknown): BoxInfo {
  const element = (this instanceof Element
    ? this
    : (globalThis as { pinrailElement?: Element }).pinrailElement!) as unknown as HTMLInputElement;
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  const visible =
    rect.width > 0 &&
    rect.height > 0 &&
    style.visibility !== "hidden" &&
    style.display !== "none" &&
    style.opacity !== "0";
  const disabled = Boolean(element.disabled) || element.getAttribute("aria-disabled") === "true";
  const label = (
    element.innerText ||
    element.getAttribute("aria-label") ||
    element.getAttribute("title") ||
    (typeof element.value === "string" ? element.value : "") ||
    ""
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return {
    visible,
    disabled,
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
    width: rect.width,
    height: rect.height,
    tag: element.tagName.toLowerCase(),
    text: label,
    inputType: element instanceof HTMLInputElement ? (element.type || "text").toLowerCase() : null,
  };
}

/** A file to attach, with its content in base64. */
export type Content = { name: string; type: string; data: string };

export type Attached =
  { ok: true; files: { name: string; size: number; type: string }[] } | { ok: false; message: string };

/** Attaches files to a file input from their content, and tells the page. */
export function attachFiles(this: unknown, contents: Content[]): Attached {
  const element = this instanceof Element ? this : (globalThis as { pinrailElement?: Element }).pinrailElement!;
  if (!(element instanceof HTMLInputElement) || element.type !== "file")
    return { ok: false, message: 'The element is not a file input (<input type="file">).' };
  if (element.disabled) return { ok: false, message: "The file input is disabled." };
  if (contents.length > 1 && !element.multiple)
    return { ok: false, message: "The file input does not accept multiple files." };
  const chosen = new DataTransfer();
  for (const { name, type, data } of contents) {
    const text = atob(data);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    chosen.items.add(new File([bytes], name, { type }));
  }
  element.files = chosen.files;
  element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, files: Array.from(element.files ?? []).map(({ name, size, type }) => ({ name, size, type })) };
}

/** Picks the options of a select element, and tells the page. */
export function chooseOptions(this: unknown, wanted: string[], mode: string): Chosen {
  const element = this instanceof Element ? this : (globalThis as { pinrailElement?: Element }).pinrailElement!;
  if (!(element instanceof HTMLSelectElement)) {
    return {
      ok: false,
      kind: "invalid",
      message: "The element is a <" + element.tagName.toLowerCase() + ">, not a <select>.",
    };
  }
  if (element.disabled) {
    return { ok: false, kind: "invalid", message: "The <select> element is disabled." };
  }
  if (wanted.length > 1 && !element.multiple) {
    return { ok: false, kind: "invalid", message: "The <select> element does not allow multiple selections." };
  }
  const options = Array.from(element.options);
  const matched: HTMLOptionElement[] = [];
  for (const item of wanted) {
    let found: HTMLOptionElement | null = null;
    if (mode === "index") {
      const idx = Number(item);
      if (Number.isInteger(idx) && idx >= 0 && idx < options.length) found = options[idx];
    } else if (mode === "value") {
      found = options.find((o) => o.value === item) ?? null;
    } else if (mode === "label") {
      found = options.find((o) => o.textContent.trim() === item || o.label === item) ?? null;
    } else {
      found =
        options.find((o) => o.value === item) ??
        options.find((o) => o.textContent.trim() === item || o.label === item) ??
        null;
    }
    if (!found) {
      const available = options
        .slice(0, 10)
        .map((o) => o.value || o.textContent.trim())
        .join(", ");
      return {
        ok: false,
        kind: "not_found",
        message: "No option matches " + JSON.stringify(item) + (available ? " (available: " + available + ")." : "."),
      };
    }
    if (found.disabled) {
      return { ok: false, kind: "invalid", message: "The option " + JSON.stringify(item) + " is disabled." };
    }
    matched.push(found);
  }
  element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  element.focus();
  const chosenSet = new Set(matched);
  for (const opt of options) {
    opt.selected = chosenSet.has(opt);
  }
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return {
    ok: true,
    selected: matched.map((o) => ({
      value: o.value,
      label: (o.textContent || o.label || "").trim(),
      index: o.index,
    })),
  };
}
