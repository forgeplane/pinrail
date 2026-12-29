// The actions in Firefox, which has no debugger to send a page real input:
// the events of each are made in the page, and what the browser does after
// real ones, such as moving the focus, is done along with them. The page can
// tell them from a person's, by `isTrusted`, and they do not show :hover
// styles or open the browser's own menus.

import { charKeyDefinition, MODIFIER_SHIFT, parseKeyChord, type KeySpec } from "../shared/keys";
import { choiceOf, clickOf, contentsOf } from "./actions";
import type { Params } from "./debuggee";
import { forgetElement, keepElement, run } from "./keptElement";
import { CommandError, type CommandResult } from "./link";
import { attachFiles, chooseOptions, measureBox } from "./pageActions";

/** How long an action has in the page, in milliseconds: less than the app waits for the answer. */
const WITHIN = 6_000;

/** Runs in the page: moves the pointer to a point, and clicks there `clicks` times. */
function pointAt(x: number, y: number, clicks: number, button: number, buttons: number, modifiers: number) {
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  const on = hit ?? document.documentElement;
  // how far the page is from the corner of the screen, which only Firefox says
  const inner = window as unknown as { mozInnerScreenX: number; mozInnerScreenY: number };
  const init = (detail: number, pressed: number) => ({
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: x,
    clientY: y,
    screenX: x + inner.mozInnerScreenX,
    screenY: y + inner.mozInnerScreenY,
    detail,
    button,
    buttons: pressed,
    altKey: Boolean(modifiers & 1),
    ctrlKey: Boolean(modifiers & 2),
    metaKey: Boolean(modifiers & 4),
    shiftKey: Boolean(modifiers & 8),
  });
  const mouse = (type: string, detail = 0, pressed = 0, more = {}) =>
    on.dispatchEvent(new MouseEvent(type, { ...init(detail, pressed), ...more }));
  const pointer = (type: string, pressed = 0, more = {}) =>
    on.dispatchEvent(
      new PointerEvent(type, { ...init(0, pressed), pointerType: "mouse", isPrimary: true, pointerId: 0, ...more }),
    );
  const moved = { button: -1 };
  pointer("pointerover", 0, moved);
  mouse("mouseover");
  for (let up: Element | null = on; up; up = up.parentElement) {
    up.dispatchEvent(
      new PointerEvent("pointerenter", { ...init(0, 0), bubbles: false, pointerType: "mouse", isPrimary: true }),
    );
    up.dispatchEvent(new MouseEvent("mouseenter", { ...init(0, 0), bubbles: false }));
  }
  pointer("pointermove", 0, moved);
  mouse("mousemove");
  for (let click = 1; click <= clicks; click++) {
    // a page that prevents the pointer's event gets none of the mouse's, as with a real one
    const heard = pointer("pointerdown", buttons);
    if (heard && mouse("mousedown", click, buttons)) {
      let focused: Element | null = on;
      const canFocus =
        "a[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable]:not([contenteditable='false'])";
      while (focused && !focused.matches(canFocus))
        focused = focused.parentElement ?? ((focused.getRootNode() as ShadowRoot).host as Element | undefined) ?? null;
      const label = on.closest("label")?.control;
      if (focused) (focused as HTMLElement).focus({ preventScroll: true });
      else if (!label) (document.activeElement as HTMLElement | null)?.blur();
    }
    pointer("pointerup");
    if (heard) mouse("mouseup", click);
    if (button === 0) mouse("click", click);
    else mouse("auxclick", click);
    if (button === 2) mouse("contextmenu", click, 0);
    if (click === 2 && button === 0) mouse("dblclick", click);
  }
}

type Step =
  | { do: "focus" | "select-all" | "to-end" | "empty" }
  | { do: "insert"; text: string }
  | { do: "key"; key: KeySpec; modifiers: number; held: KeySpec[] };

/** Runs in the page: presses keys and writes text where the focus is, with what the browser does for each. */
function sendKeys(steps: Step[]) {
  const kept = (globalThis as { pinrailElement?: Element }).pinrailElement as HTMLElement | undefined;
  const focused = (): HTMLElement => {
    let at = document.activeElement;
    while (at?.shadowRoot?.activeElement) at = at.shadowRoot.activeElement;
    return (at ?? document.body) as HTMLElement;
  };
  type Field = HTMLInputElement | HTMLTextAreaElement;
  const isField = (e: Element): e is Field => e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement;
  // these have parts of their own to type in, which a script reaches only as a whole
  const WHOLE = ["date", "time", "month", "week", "datetime-local", "color", "range"];
  const NOT_TEXT = ["button", "submit", "reset", "checkbox", "radio", "file", "image", "hidden", ...WHOLE];
  const editable = (e: HTMLElement) =>
    isField(e) ? !e.readOnly && !e.disabled && !NOT_TEXT.includes(e.type) : e.isContentEditable;
  const setValue = (field: Field, value: string) => {
    field.value = value;
    field.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const insert = (text: string) => {
    const at = focused();
    if (editable(at)) document.execCommand("insertText", false, text);
  };
  const selectAll = (at: HTMLElement) => {
    if (isField(at)) at.select();
    else getSelection()?.selectAllChildren(at.isContentEditable ? at : document.body);
  };

  /** What the browser does after a key that the page did not prevent. */
  const act = (key: KeySpec, modifiers: number) => {
    const at = focused();
    const shift = Boolean(modifiers & 8);
    const shortcut = Boolean(modifiers & 7);
    if (shortcut) {
      if (key.key.toLowerCase() === "a" && modifiers & 6) selectAll(at);
      return;
    }
    if (key.key === "Enter") {
      if (at instanceof HTMLTextAreaElement) insert("\n");
      else if (at.isContentEditable) document.execCommand(shift ? "insertLineBreak" : "insertParagraph");
      else if (at instanceof HTMLInputElement && !["button", "submit", "reset", "image", "file"].includes(at.type)) {
        at.dispatchEvent(new Event("change", { bubbles: true }));
        const form = at.form;
        const button = [...(form?.elements ?? [])].find(
          (e) => (e instanceof HTMLButtonElement || e instanceof HTMLInputElement) && /^(submit|image)$/.test(e.type),
        ) as HTMLButtonElement | undefined;
        const fields = [...(form?.elements ?? [])].filter(
          (e) => e instanceof HTMLInputElement && !NOT_TEXT.filter((type) => !WHOLE.includes(type)).includes(e.type),
        );
        // a form without a button is sent by Enter only from its single field
        if (button) button.click();
        else if (form && fields.length === 1) form.requestSubmit();
      } else if (at.matches("a[href], button, summary, input")) at.click();
    } else if (key.key === " " && !editable(at)) {
      if (at.matches("button, summary, input")) at.click();
      else scrollBy({ top: (shift ? -0.9 : 0.9) * innerHeight });
    } else if (key.text !== undefined) insert(key.text);
    else if (key.key === "Backspace" || key.key === "Delete") {
      if (editable(at)) document.execCommand(key.key === "Delete" ? "forwardDelete" : "delete");
    } else if (key.key === "Tab") {
      const all = [
        ...document.querySelectorAll<HTMLElement>(
          "a[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable]",
        ),
      ].filter((e) => e.tabIndex >= 0 && !(e as HTMLInputElement).disabled && e.checkVisibility());
      const order = [
        ...all.filter((e) => e.tabIndex > 0).sort((a, b) => a.tabIndex - b.tabIndex),
        ...all.filter((e) => e.tabIndex === 0),
      ];
      const from = order.indexOf(at);
      const next = from < 0 && shift ? order.length - 1 : from + (shift ? -1 : 1);
      if (order[next]) order[next].focus();
      else at.blur();
    } else if (key.key === "Escape") {
      const dialog = [...document.querySelectorAll<HTMLDialogElement>("dialog:modal")].at(-1);
      if (dialog?.dispatchEvent(new Event("cancel", { cancelable: true }))) dialog.close();
    } else if (/^(Arrow|Home|End|Page)/.test(key.key)) move(at, key.key, shift);
  };
  const move = (at: HTMLElement, key: string, shift: boolean) => {
    const back = ["ArrowLeft", "ArrowUp", "Home", "PageUp"].includes(key);
    if (
      at instanceof HTMLSelectElement ||
      (at instanceof HTMLInputElement && ["radio", "range", "number"].includes(at.type))
    ) {
      if (at instanceof HTMLSelectElement) {
        const last = at.options.length - 1;
        const to = key === "Home" ? 0 : key === "End" ? last : at.selectedIndex + (back ? -1 : 1);
        if (to < 0 || to > last || to === at.selectedIndex) return;
        at.selectedIndex = to;
      } else if (at.type === "radio") {
        const group = [...document.querySelectorAll<HTMLInputElement>("input[type=radio]")].filter(
          (e) => e.name === at.name && e.form === at.form && !e.disabled,
        );
        group.at((group.indexOf(at) + (back ? -1 : 1)) % group.length)?.focus();
        return focused().click();
      } else {
        const up = key === "ArrowUp" || (key === "ArrowRight" && at.type === "range");
        const down = key === "ArrowDown" || (key === "ArrowLeft" && at.type === "range");
        if (!up && !down) return;
        if (up) at.stepUp();
        else at.stepDown();
      }
      at.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true }));
      at.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (editable(at)) {
      const by =
        key === "ArrowLeft" || key === "ArrowRight" ? "character" : /^Arrow/.test(key) ? "line" : "lineboundary";
      getSelection()?.modify(shift ? "extend" : "move", back ? "backward" : "forward", by);
    } else if (key === "Home" || key === "End") scrollTo({ top: back ? 0 : document.documentElement.scrollHeight });
    else {
      const far = /^Page/.test(key) ? innerHeight * 0.9 : 40;
      const by = back ? -far : far;
      scrollBy(key === "ArrowLeft" || key === "ArrowRight" ? { left: by } : { top: by });
    }
  };

  const press = (type: string, key: KeySpec, modifiers: number) =>
    focused().dispatchEvent(
      new KeyboardEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        view: window,
        key: key.key,
        code: key.code,
        // what older pages read; a character's own code for the press that writes it
        keyCode: type === "keypress" ? (key.text ?? "").charCodeAt(0) : key.windowsVirtualKeyCode,
        charCode: type === "keypress" ? (key.text ?? "").charCodeAt(0) : 0,
        altKey: Boolean(modifiers & 1),
        ctrlKey: Boolean(modifiers & 2),
        metaKey: Boolean(modifiers & 4),
        shiftKey: Boolean(modifiers & 8),
      } as KeyboardEventInit),
    );

  for (const step of steps) {
    if (step.do === "focus") {
      kept?.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      kept?.focus();
    } else if (step.do === "select-all") selectAll(focused());
    else if (step.do === "to-end") {
      const at = focused();
      if (!isField(at)) continue;
      try {
        at.setSelectionRange(at.value.length, at.value.length);
      } catch {
        // a field such as a number's has no caret to set
      }
    } else if (step.do === "empty") {
      const at = focused();
      if (isField(at) && at.value !== "") setValue(at, "");
    } else if (step.do === "insert") {
      const at = focused();
      if (at instanceof HTMLInputElement && WHOLE.includes(at.type)) setValue(at, step.text);
      else insert(step.text);
    } else if (step.do === "key") {
      for (const key of step.held) press("keydown", key, step.modifiers);
      const { key, modifiers } = step;
      let goes = press("keydown", key, modifiers);
      if (goes && key.text !== undefined) goes = press("keypress", key, modifiers);
      if (goes) act(key, modifiers);
      press("keyup", key, modifiers);
      for (const held of [...step.held].reverse()) press("keyup", held, 0);
    }
  }
}

type Dragged = { from: { x: number; y: number }; to: { x: number; y: number }; html5: boolean };

/** Runs in the page: drags the element kept onto the target kept. */
async function dragOver(steps: number): Promise<Dragged> {
  const { pinrailElement: source, pinrailTarget: target } = globalThis as {
    pinrailElement?: Element;
    pinrailTarget?: Element;
  };
  const middle = (e: Element) => {
    const box = e.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  };
  const from = middle(source!);
  const to = middle(target!);
  const under = ({ x, y }: { x: number; y: number }, otherwise: Element) => {
    let hit = document.elementFromPoint(x, y);
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === hit) break;
      hit = inner;
    }
    return hit ?? otherwise;
  };
  const at = (point: { x: number; y: number }, buttons: number, button = 0) => ({
    bubbles: true,
    cancelable: true,
    composed: true,
    view: window,
    clientX: point.x,
    clientY: point.y,
    button,
    buttons,
  });
  const mouse = (on: Element, type: string, point: { x: number; y: number }, buttons: number) => {
    const button = type === "move" ? -1 : 0;
    const heard = on.dispatchEvent(
      new PointerEvent(`pointer${type}`, {
        ...at(point, buttons, button),
        pointerType: "mouse",
        isPrimary: true,
        pointerId: 0,
      }),
    );
    return on.dispatchEvent(new MouseEvent(`mouse${type}`, at(point, buttons))) && heard;
  };
  // a page may wait for the next frame between moves; a tab in the background draws none
  const pause = () => (document.hidden ? Promise.resolve() : new Promise((done) => setTimeout(done, 12)));

  const start = under(from, source!);
  mouse(start, "move", from, 0);
  const free = mouse(start, "down", from, 1);
  const draggable = start.closest<HTMLElement>("[draggable='true'], a[href]:not([draggable='false'])");
  if (free && draggable) {
    const dataTransfer = new DataTransfer();
    const drag = (on: Element, type: string, point: { x: number; y: number }) =>
      on.dispatchEvent(new DragEvent(type, { ...at(point, 1), dataTransfer }));
    if (drag(draggable, "dragstart", from)) {
      const over = under(to, target!);
      drag(draggable, "drag", from);
      drag(over, "dragenter", to);
      await pause();
      // a target takes a drop by preventing what the browser does with the drag over it
      if (!drag(over, "dragover", to)) drag(over, "drop", to);
      else drag(over, "dragleave", to);
      drag(draggable, "dragend", to);
      return { from, to, html5: true };
    }
  }
  for (let i = 1; i <= steps; i++) {
    const point = { x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps };
    mouse(under(point, target!), "move", point, 1);
    await pause();
  }
  mouse(under(to, target!), "up", to, 0);
  return { from, to, html5: false };
}

/** Runs an action, for as long as the page may take. A dialog that the
 *  action opens stops the page, and only the person can answer it. */
async function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new CommandError(
            "browser_timeout",
            "The page did not answer within 6 seconds. If it shows a dialog, such as a confirmation, " +
              "the person must answer it: Firefox does not let Pinrail do so.",
          ),
        ),
      WITHIN,
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Finds the element of an action, and refuses one that input cannot reach. */
async function reach(tabId: number, selector: string, purpose: string) {
  const matches = await keepElement(tabId, selector);
  const box = await run(tabId, measureBox, []);
  if (!box.visible) throw new CommandError("invalid", `The element ${selector} is not visible, so it ${purpose}.`);
  return { box, matches };
}

function named(value: unknown, what: string): string {
  const selector = String(value ?? "").trim();
  if (!selector) throw new CommandError("invalid", `Name ${what} with a selector.`);
  return selector;
}

const about = (selector: string, matches: number, box: { tag: string; text: string; x: number; y: number }) => ({
  selector,
  matches,
  tag: box.tag,
  text: box.text,
  x: Math.round(box.x),
  y: Math.round(box.y),
});

async function click(tabId: number, params: Params): Promise<CommandResult> {
  const selector = named(params.selector, "the element to click");
  const { btn, clicks, mods } = clickOf(params);
  const { box, matches } = await reach(tabId, selector, "cannot be clicked");
  if (box.disabled) throw new CommandError("invalid", `The element ${selector} is disabled.`);
  const button = { left: 0, middle: 1, right: 2 }[btn.button];
  await run(tabId, pointAt, [box.x, box.y, clicks, button, btn.buttons, mods.mask]);
  return { result: { ...about(selector, matches, box), button: btn.button, clicks } };
}

async function hover(tabId: number, params: Params): Promise<CommandResult> {
  const selector = named(params.selector, "the element to hover over");
  const { box, matches } = await reach(tabId, selector, "cannot be reached by the pointer");
  await run(tabId, pointAt, [box.x, box.y, 0, 0, 0, 0]);
  return { result: about(selector, matches, box) };
}

/** One press of a key, with the Shift that its character needs. */
const tap = (key: KeySpec): Step => ({ do: "key", key, modifiers: key.shifted ? MODIFIER_SHIFT : 0, held: [] });

/** The most characters typed key by key; a longer text is written at once. */
const KEY_BY_KEY_MAX = 200;

async function type(tabId: number, params: Params): Promise<CommandResult> {
  const selector = named(params.selector, "the element to type into");
  if (typeof params.text !== "string") throw new CommandError("invalid", "Provide the text to type.");
  const { text } = params;
  const { box, matches } = await reach(tabId, selector, "cannot be typed into");
  if (box.disabled) throw new CommandError("invalid", `The element ${selector} is disabled.`);
  await run(tabId, pointAt, [box.x, box.y, 1, 0, 1, 0]);

  const key = (name: string): Step[] => {
    const parsed = parseKeyChord(name);
    return parsed.ok ? [tap(parsed.chord.key)] : [];
  };
  const whole =
    text.length > KEY_BY_KEY_MAX ||
    ["date", "time", "month", "week", "datetime-local", "color", "range"].includes(box.inputType ?? "");
  const steps: Step[] = [{ do: "focus" }];
  if (params.clear) steps.push({ do: "select-all" }, ...key("Backspace"), { do: "empty" });
  else steps.push({ do: "to-end" });
  if (whole) steps.push({ do: "insert", text });
  else
    for (const ch of text) {
      const known = charKeyDefinition(ch);
      steps.push(known ? tap(known) : { do: "insert", text: ch });
    }
  if (params.submit) steps.push(...key("Enter"));
  await run(tabId, sendKeys, [steps]);
  return {
    result: {
      selector,
      matches,
      tag: box.tag,
      length: text.length,
      cleared: Boolean(params.clear),
      submitted: Boolean(params.submit),
      secret: box.inputType === "password",
    },
  };
}

async function press(tabId: number, params: Params): Promise<CommandResult> {
  const name = String(params.key ?? "");
  const parsed = parseKeyChord(name);
  if (!parsed.ok) throw new CommandError("invalid", parsed.error);
  const { modifiers, modifierKeys, key } = parsed.chord;
  const selector = typeof params.selector === "string" ? params.selector.trim() : "";
  if (selector) await keepElement(tabId, selector);
  const steps: Step[] = [{ do: "key", key, modifiers, held: modifierKeys }];
  if (selector) steps.unshift({ do: "focus" });
  await run(tabId, sendKeys, [steps]);
  return { result: { key: name, ...(selector ? { selector } : {}) } };
}

async function select(tabId: number, params: Params): Promise<CommandResult> {
  const selector = named(params.selector, "the <select> element");
  const { values, by } = choiceOf(params);
  const matches = await keepElement(tabId, selector);
  const chosen = await run(tabId, chooseOptions, [values, by]);
  if (!chosen.ok) throw new CommandError(chosen.kind, chosen.message);
  return { result: { selector, matches, selected: chosen.selected } };
}

async function upload(tabId: number, params: Params): Promise<CommandResult> {
  const selector = named(params.selector, "the file input");
  const matches = await keepElement(tabId, selector);
  const attached = await run(tabId, attachFiles, [contentsOf(params) ?? []]);
  if (!attached.ok) throw new CommandError("invalid", attached.message);
  return { result: { selector, matches, files: attached.files } };
}

async function drag(tabId: number, params: Params): Promise<CommandResult> {
  const source = named(params.source, "the element to drag");
  const target = named(params.target, "the element to drop it on");
  const steps = Math.max(1, Math.min(Number(params.steps) || 10, 50));
  // the target is measured first, so that the source is the one left in view
  await reach(tabId, target, "cannot be dropped on");
  await keepElement(tabId, target, "pinrailTarget");
  await reach(tabId, source, "cannot be dragged");
  const { from, to, html5 } = await run(tabId, dragOver, [steps]);
  const rounded = ({ x, y }: { x: number; y: number }) => ({ x: Math.round(x), y: Math.round(y) });
  return { result: { source, target, from: rounded(from), to: rounded(to), html5 } };
}

const ACTS: Record<string, (tabId: number, params: Params) => Promise<CommandResult>> = {
  click,
  hover,
  type,
  press,
  select,
  upload,
  drag,
};

/** Runs an action with events made in the page, or answers null when the command is not one. */
export async function runScripted(tabId: number, command: string, params: Params): Promise<CommandResult | null> {
  if (!Object.hasOwn(ACTS, command)) return null;
  try {
    return await inTime(ACTS[command](tabId, params));
  } finally {
    // a page that a dialog stops answers only after it
    void forgetElement(tabId);
  }
}
