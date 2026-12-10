// Structured page actions run through Chrome's debugger protocol so every
// click, keystroke, upload, drag and dialog answer produces genuine trusted
// browser events (`isTrusted === true`) instead of synthetic DOM calls.

import { charKeyDefinition, MODIFIER_SHIFT, parseKeyChord, parseModifiers, type KeySpec } from "../shared/keys";
import { debuggerMessage, type Params, type Send, type Target } from "./debuggee";
import { CommandError, type CommandResult } from "./link";

export type OpenDialog = {
  type: string;
  message: string;
  url: string;
  default_prompt: string;
};

export type DialogContext = {
  get(): OpenDialog | undefined;
  clear(): void;
};

type ElementFinder = (send: Send, selector: string) => Promise<{ objectId: string; matches: number }>;

type BoxInfo = {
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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs `work` while watching for a JS dialog (`alert`/`confirm`/`prompt`).
 *  Because Chromium pauses mouse/keyboard dispatch while a JS dialog is open,
 *  settling immediately on `Page.javascriptDialogOpening` prevents deadlock and
 *  lets the agent answer with `pinrail browser dialog`. */
async function withDialogWatch<T>(target: Target, work: () => Promise<T>): Promise<{ value?: T; dialog?: OpenDialog }> {
  let resolveDialog!: (dialog: OpenDialog) => void;
  const dialogOpened = new Promise<OpenDialog>((resolve) => {
    resolveDialog = resolve;
  });
  const stop = target.on("Page.javascriptDialogOpening", (params) => {
    resolveDialog({
      type: String(params.type ?? "alert"),
      message: String(params.message ?? ""),
      url: String(params.url ?? ""),
      default_prompt: String(params.defaultPrompt ?? ""),
    });
  });

  let dialogWon = false;
  const run = work().then(
    (value) => ({ ok: true as const, value }),
    (error) => {
      if (dialogWon) return { ok: true as const, value: undefined };
      return { ok: false as const, error };
    },
  );
  try {
    const first = await Promise.race([
      run,
      dialogOpened.then((dialog) => {
        dialogWon = true;
        return { ok: true as const, dialog };
      }),
    ]);
    if (!first.ok) throw first.error;
    return "dialog" in first ? { dialog: first.dialog } : { value: first.value };
  } finally {
    stop();
  }
}

/** Scrolls an element into the center of the viewport and measures its CSS viewport box. */
async function locateBox(send: Send, objectId: string): Promise<BoxInfo> {
  const { result } = await send("Runtime.callFunctionOn", {
    objectId,
    returnByValue: true,
    functionDeclaration: `function () {
      this.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const rect = this.getBoundingClientRect();
      const style = getComputedStyle(this);
      const visible =
        rect.width > 0 &&
        rect.height > 0 &&
        style.visibility !== "hidden" &&
        style.display !== "none" &&
        style.opacity !== "0";
      const disabled = Boolean(this.disabled) || this.getAttribute("aria-disabled") === "true";
      const label = (
        this.innerText ||
        this.getAttribute("aria-label") ||
        this.getAttribute("title") ||
        (typeof this.value === "string" ? this.value : "") ||
        ""
      )
        .replace(/\\s+/g, " ")
        .trim()
        .slice(0, 80);
      return {
        visible,
        disabled,
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        width: rect.width,
        height: rect.height,
        tag: this.tagName.toLowerCase(),
        text: label,
        inputType: this instanceof HTMLInputElement ? (this.type || "text").toLowerCase() : null,
      };
    }`,
  });
  return result.value as BoxInfo;
}

const BUTTON_MASKS: Record<string, { button: "left" | "right" | "middle"; buttons: number }> = {
  left: { button: "left", buttons: 1 },
  right: { button: "right", buttons: 2 },
  middle: { button: "middle", buttons: 4 },
};

async function dispatchKey(send: Send, spec: KeySpec, modifiers: number, phase: "keyDown" | "keyUp"): Promise<void> {
  const payload: Params = {
    type: phase,
    key: spec.key,
    code: spec.code,
    windowsVirtualKeyCode: spec.windowsVirtualKeyCode,
    nativeVirtualKeyCode: spec.windowsVirtualKeyCode,
    modifiers,
  };
  if (phase === "keyDown" && spec.text !== undefined) {
    payload.text = spec.text;
    payload.unmodifiedText = spec.text;
  }
  await send("Input.dispatchKeyEvent", payload);
}

async function tapKey(send: Send, spec: KeySpec, modifiers = 0): Promise<void> {
  const mods = spec.shifted ? modifiers | MODIFIER_SHIFT : modifiers;
  await dispatchKey(send, spec, mods, "keyDown");
  await dispatchKey(send, spec, mods, "keyUp");
}

export async function click(target: Target, find: ElementFinder, params: Params): Promise<CommandResult> {
  const selector = String(params.selector ?? "").trim();
  if (!selector) throw new CommandError("invalid", "Name the element to click with a selector.");
  const buttonName = String(params.button ?? "left").toLowerCase();
  const btn = BUTTON_MASKS[buttonName];
  if (!btn) {
    throw new CommandError("invalid", `Unknown mouse button ${JSON.stringify(buttonName)}: use left, right or middle.`);
  }
  const clicks = params.double ? 2 : Math.max(1, Math.min(Number(params.count) || 1, 3));
  const mods = parseModifiers(params.modifiers);
  if (!mods.ok) throw new CommandError("invalid", mods.error);

  const { objectId, matches } = await find(target.send, selector);
  const box = await locateBox(target.send, objectId);
  if (!box.visible) {
    throw new CommandError("invalid", `The element ${selector} is not visible, so it cannot be clicked.`);
  }
  if (box.disabled) {
    throw new CommandError("invalid", `The element ${selector} is disabled.`);
  }

  const x = Math.round(box.x * 10) / 10;
  const y = Math.round(box.y * 10) / 10;

  const { dialog } = await withDialogWatch(target, async () => {
    await target.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, modifiers: mods.mask });
    for (let c = 1; c <= clicks; c++) {
      await target.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x,
        y,
        button: btn.button,
        buttons: btn.buttons,
        clickCount: c,
        modifiers: mods.mask,
      });
      await target.send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x,
        y,
        button: btn.button,
        buttons: 0,
        clickCount: c,
        modifiers: mods.mask,
      });
    }
  });

  return {
    result: {
      selector,
      matches,
      tag: box.tag,
      text: box.text,
      x: Math.round(box.x),
      y: Math.round(box.y),
      button: btn.button,
      clicks,
      ...(dialog ? { dialog } : {}),
    },
  };
}

/** Moves the pointer over an element with a trusted mouse event, for menus, tooltips and :hover styles. */
export async function hover(target: Target, find: ElementFinder, params: Params): Promise<CommandResult> {
  const selector = String(params.selector ?? "").trim();
  if (!selector) throw new CommandError("invalid", "Name the element to hover over with a selector.");
  const { objectId, matches } = await find(target.send, selector);
  const box = await locateBox(target.send, objectId);
  if (!box.visible) {
    throw new CommandError("invalid", `The element ${selector} is not visible, so the pointer cannot reach it.`);
  }
  const x = Math.round(box.x * 10) / 10;
  const y = Math.round(box.y * 10) / 10;
  await target.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  return { result: { selector, matches, tag: box.tag, text: box.text, x: Math.round(box.x), y: Math.round(box.y) } };
}

/** Max characters dispatched key-by-key; longer strings use trusted `Input.insertText` for speed. */
const KEY_BY_KEY_MAX = 200;

export async function typeText(target: Target, find: ElementFinder, params: Params): Promise<CommandResult> {
  const selector = String(params.selector ?? "").trim();
  if (!selector) throw new CommandError("invalid", "Name the element to type into with a selector.");
  if (typeof params.text !== "string") throw new CommandError("invalid", "Provide the text to type.");
  const text = params.text;

  const { objectId, matches } = await find(target.send, selector);
  const box = await locateBox(target.send, objectId);
  if (!box.visible) {
    throw new CommandError("invalid", `The element ${selector} is not visible, so it cannot be typed into.`);
  }
  if (box.disabled) {
    throw new CommandError("invalid", `The element ${selector} is disabled.`);
  }

  // Click to establish genuine user focus, then ensure focus & optional selection for --clear
  await target.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
  await target.send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: box.x,
    y: box.y,
    button: "left",
    buttons: 1,
    clickCount: 1,
  });
  await target.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: box.x,
    y: box.y,
    button: "left",
    buttons: 0,
    clickCount: 1,
  });

  await target.send("Runtime.callFunctionOn", {
    objectId,
    returnByValue: true,
    arguments: [{ value: Boolean(params.clear) }],
    functionDeclaration: `function (clear) {
      if (typeof this.focus === "function") this.focus();
      if (clear) {
        if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) {
          try {
            this.select();
          } catch {
            // inputs like number/email may reject selection in some builds
          }
        } else if (this.isContentEditable) {
          const range = document.createRange();
          range.selectNodeContents(this);
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
      } else if (this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) {
        try {
          const end = this.value.length;
          this.setSelectionRange(end, end);
        } catch {
          // non-selectable input types keep default caret
        }
      }
    }`,
  });

  const { dialog } = await withDialogWatch(target, async () => {
    if (params.clear) {
      const backspace = parseKeyChord("Backspace");
      if (backspace.ok) await tapKey(target.send, backspace.chord.key);
      // Guarantee empty value on input types where select()+Backspace could leave text
      await target.send("Runtime.callFunctionOn", {
        objectId,
        returnByValue: true,
        functionDeclaration: `function () {
          if ((this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement) && this.value !== "") {
            const proto = this instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
            setter?.call(this, "");
            this.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }`,
      });
    }

    if (text.length > KEY_BY_KEY_MAX) {
      await target.send("Input.insertText", { text });
    } else {
      for (const ch of text) {
        const def = charKeyDefinition(ch);
        if (def) {
          await tapKey(target.send, def);
        } else {
          await target.send("Input.insertText", { text: ch });
        }
      }
    }

    if (params.submit) {
      const enter = parseKeyChord("Enter");
      if (enter.ok) await tapKey(target.send, enter.chord.key);
    }
  });

  return {
    result: {
      selector,
      matches,
      tag: box.tag,
      length: text.length,
      cleared: Boolean(params.clear),
      submitted: Boolean(params.submit),
      secret: box.inputType === "password",
      ...(dialog ? { dialog } : {}),
    },
  };
}

export async function pressKey(target: Target, find: ElementFinder, params: Params): Promise<CommandResult> {
  const rawKey = String(params.key ?? "");
  const parsed = parseKeyChord(rawKey);
  if (!parsed.ok) throw new CommandError("invalid", parsed.error);
  const { modifiers, modifierKeys, key } = parsed.chord;

  const selector = typeof params.selector === "string" && params.selector.trim() ? params.selector.trim() : undefined;
  if (selector) {
    const { objectId } = await find(target.send, selector);
    await target.send("Runtime.callFunctionOn", {
      objectId,
      returnByValue: true,
      functionDeclaration: `function () {
        this.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        if (typeof this.focus === "function") this.focus();
      }`,
    });
  }

  const { dialog } = await withDialogWatch(target, async () => {
    for (const mod of modifierKeys) {
      await dispatchKey(target.send, mod, modifiers, "keyDown");
    }
    await dispatchKey(target.send, key, modifiers, "keyDown");
    await dispatchKey(target.send, key, modifiers, "keyUp");
    for (let i = modifierKeys.length - 1; i >= 0; i--) {
      await dispatchKey(target.send, modifierKeys[i], 0, "keyUp");
    }
  });

  return {
    result: {
      key: rawKey,
      ...(selector ? { selector } : {}),
      ...(dialog ? { dialog } : {}),
    },
  };
}

export async function selectOption(target: Target, find: ElementFinder, params: Params): Promise<CommandResult> {
  const selector = String(params.selector ?? "").trim();
  if (!selector) throw new CommandError("invalid", "Name the <select> element with a selector.");
  const values = Array.isArray(params.values)
    ? params.values.map((v) => String(v))
    : params.value !== undefined
      ? [String(params.value)]
      : [];
  if (values.length === 0) throw new CommandError("invalid", "Provide at least one option value to select.");
  const by = String(params.by ?? "auto").toLowerCase();
  if (!["auto", "value", "label", "index"].includes(by)) {
    throw new CommandError("invalid", `Unknown --by mode ${JSON.stringify(by)}: use auto, value, label or index.`);
  }

  const { objectId, matches } = await find(target.send, selector);

  const { value: selected, dialog } = await withDialogWatch(target, async () => {
    const { result } = await target.send("Runtime.callFunctionOn", {
      objectId,
      returnByValue: true,
      arguments: [{ value: values }, { value: by }],
      functionDeclaration: `function (wanted, mode) {
        if (!(this instanceof HTMLSelectElement)) {
          return { ok: false, kind: "invalid", message: "The element is a <" + this.tagName.toLowerCase() + ">, not a <select>." };
        }
        if (this.disabled) {
          return { ok: false, kind: "invalid", message: "The <select> element is disabled." };
        }
        if (wanted.length > 1 && !this.multiple) {
          return { ok: false, kind: "invalid", message: "The <select> element does not allow multiple selections." };
        }
        const options = Array.from(this.options);
        const matched = [];
        for (const item of wanted) {
          let found = null;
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
            const available = options.slice(0, 10).map((o) => o.value || o.textContent.trim()).join(", ");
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
        this.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
        this.focus();
        const chosenSet = new Set(matched);
        for (const opt of options) {
          opt.selected = chosenSet.has(opt);
        }
        this.dispatchEvent(new Event("input", { bubbles: true }));
        this.dispatchEvent(new Event("change", { bubbles: true }));
        return {
          ok: true,
          selected: matched.map((o) => ({
            value: o.value,
            label: (o.textContent || o.label || "").trim(),
            index: o.index,
          })),
        };
      }`,
    });
    return result.value as
      | { ok: true; selected: { value: string; label: string; index: number }[] }
      | { ok: false; kind: "invalid" | "not_found"; message: string };
  });

  if (selected && !selected.ok) {
    throw new CommandError(selected.kind, selected.message);
  }

  return {
    result: {
      selector,
      matches,
      selected: selected?.ok ? selected.selected : [],
      ...(dialog ? { dialog } : {}),
    },
  };
}

export async function uploadFiles(target: Target, find: ElementFinder, params: Params): Promise<CommandResult> {
  const selector = String(params.selector ?? "").trim();
  if (!selector) throw new CommandError("invalid", "Name the file input with a selector.");
  const files = Array.isArray(params.files) ? params.files.map((f) => String(f)).filter(Boolean) : [];
  if (files.length === 0) throw new CommandError("invalid", "Provide at least one local file path to upload.");

  const { objectId, matches } = await find(target.send, selector);
  const { result: check } = await target.send("Runtime.callFunctionOn", {
    objectId,
    returnByValue: true,
    arguments: [{ value: files.length }],
    functionDeclaration: `function (count) {
      if (!(this instanceof HTMLInputElement) || this.type.toLowerCase() !== "file") {
        return { ok: false, message: 'The element is not a file input (<input type="file">).' };
      }
      if (this.disabled) return { ok: false, message: "The file input is disabled." };
      if (count > 1 && !this.multiple) {
        return { ok: false, message: "The file input does not accept multiple files." };
      }
      return { ok: true };
    }`,
  });
  const checked = check.value as { ok: boolean; message?: string };
  if (!checked.ok) {
    throw new CommandError("invalid", checked.message ?? "Cannot attach files to this element.");
  }

  await target.send("DOM.setFileInputFiles", { files, objectId });

  const { result: readBack } = await target.send("Runtime.callFunctionOn", {
    objectId,
    returnByValue: true,
    functionDeclaration: `function () {
      return Array.from(this.files || []).map((f) => ({ name: f.name, size: f.size, type: f.type }));
    }`,
  });

  return {
    result: {
      selector,
      matches,
      files: (readBack.value as { name: string; size: number; type: string }[]) ?? [],
    },
  };
}

export async function dragElement(target: Target, find: ElementFinder, params: Params): Promise<CommandResult> {
  const source = String(params.source ?? "").trim();
  const destination = String(params.target ?? "").trim();
  if (!source || !destination) {
    throw new CommandError("invalid", "Name both the source and target elements with selectors.");
  }
  const steps = Math.max(1, Math.min(Number(params.steps) || 10, 50));

  const src = await find(target.send, source);
  const dst = await find(target.send, destination);
  const from = await locateBox(target.send, src.objectId);
  if (!from.visible) {
    throw new CommandError("invalid", `The source element ${source} is not visible, so it cannot be dragged.`);
  }
  const to = await locateBox(target.send, dst.objectId);
  if (!to.visible) {
    throw new CommandError("invalid", `The target element ${destination} is not visible.`);
  }
  // Re-locate source in case scrolling target shifted viewport coordinates
  const start = await locateBox(target.send, src.objectId);

  let intercepted: Params | null = null;
  const stopDrag = target.on("Input.dragIntercepted", (event) => {
    intercepted = (event.data as Params) ?? {};
  });

  await target.send("Input.setInterceptDrags", { enabled: true }).catch(() => {});

  let usedHtml5 = false;
  let endX = to.x;
  let endY = to.y;
  let dialog: OpenDialog | undefined;

  try {
    const raced = await withDialogWatch(target, async () => {
      await target.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x, y: start.y });
      await target.send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: start.x,
        y: start.y,
        button: "left",
        buttons: 1,
        clickCount: 1,
      });

      // Re-measure target relative to current viewport without moving mouse off source
      const { result: dstRect } = await target.send("Runtime.callFunctionOn", {
        objectId: dst.objectId,
        returnByValue: true,
        functionDeclaration: `function () {
          const r = this.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        }`,
      });
      endX = (dstRect.value as { x: number; y: number }).x;
      endY = (dstRect.value as { x: number; y: number }).y;

      for (let i = 1; i <= steps; i++) {
        const ratio = i / steps;
        const x = start.x + (endX - start.x) * ratio;
        const y = start.y + (endY - start.y) * ratio;
        await target.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x,
          y,
          button: "left",
          buttons: 1,
        });
        if (intercepted) {
          usedHtml5 = true;
          await target.send("Input.dispatchDragEvent", { type: "dragEnter", x: endX, y: endY, data: intercepted });
          await target.send("Input.dispatchDragEvent", { type: "dragOver", x: endX, y: endY, data: intercepted });
          await target.send("Input.dispatchDragEvent", { type: "drop", x: endX, y: endY, data: intercepted });
          break;
        }
        await sleep(12);
      }

      if (!usedHtml5) {
        await target.send("Input.dispatchMouseEvent", {
          type: "mouseReleased",
          x: endX,
          y: endY,
          button: "left",
          buttons: 0,
          clickCount: 1,
        });
      }
    });
    dialog = raced.dialog;
  } finally {
    stopDrag();
    await target.send("Input.setInterceptDrags", { enabled: false }).catch(() => {});
  }

  return {
    result: {
      source,
      target: destination,
      from: { x: Math.round(start.x), y: Math.round(start.y) },
      to: { x: Math.round(endX), y: Math.round(endY) },
      html5: usedHtml5,
      ...(dialog ? { dialog } : {}),
    },
  };
}

export async function handleDialog(target: Target, params: Params, dialogs: DialogContext): Promise<CommandResult> {
  const action = String(params.action ?? "").toLowerCase();
  if (action !== "accept" && action !== "dismiss") {
    throw new CommandError("invalid", `Unknown dialog action ${JSON.stringify(action)}: use accept or dismiss.`);
  }
  const accept = action === "accept";
  const promptText = typeof params.text === "string" ? params.text : undefined;
  const known = dialogs.get();
  try {
    await target.send("Page.handleJavaScriptDialog", {
      accept,
      ...(promptText !== undefined ? { promptText } : {}),
    });
  } catch (error) {
    const msg = debuggerMessage(error);
    if (/no dialog is showing/i.test(msg)) {
      dialogs.clear();
      throw new CommandError("not_found", "No JavaScript dialog is open on this tab.");
    }
    throw error;
  }
  dialogs.clear();
  return {
    result: {
      handled: true,
      action,
      ...(known ? { type: known.type, message: known.message } : {}),
      ...(promptText !== undefined ? { text: promptText } : {}),
    },
  };
}
