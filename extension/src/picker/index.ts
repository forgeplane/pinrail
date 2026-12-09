// The picker's content script, which the service worker injects into a
// tab's frames when the person starts picking. Injecting it again starts
// picking again.
//
// One picker serves a document and the same-origin iframes inside it,
// which it reaches by itself. A frame of another origin gets its own.

import type { CopiedPick, PickerCommand, PickerEvent } from "../shared/messages";
import type { Frame, Pick, Rect } from "../shared/pick";
import { copyText, formatPickMarkdown } from "../shared/pickMarkdown";
import { Overlay, sizeOf } from "./overlay";
import { elementPick, regionPick } from "./pick";
import { SHADOW_JOIN, isHandWritten, selectorFor } from "./selector";
import { endTyping, typeIntoPanel } from "./typing";

/** The attribute that marks the element DevTools' Elements panel selected. */
const INSPECTED = "data-pinrail-inspected";

/** How far the pointer moves with the button down before a click becomes a region. */
const DRAG_THRESHOLD = 5;

const POINTER_EVENTS = ["pointermove", "pointerdown", "pointerup", "pointercancel", "pointerover", "pointerout"];
/** What the page would take as a click, which the picker keeps from it. */
const CLICK_EVENTS = ["mousedown", "mouseup", "click", "dblclick"];
const OTHER_EVENTS = ["keydown", "keyup", "blur", "scroll", "resize"];
const EVENTS = [...POINTER_EVENTS, ...CLICK_EVENTS, ...OTHER_EVENTS];

const COPY_HINT = /mac/i.test(navigator.platform) ? "· ⌘ Copy" : "· Ctrl Copy";
/** How long the emerald `Copied` confirmation stays visible before ending picking. */
const COPIED_HOLD_MS = 450;

type Drag = { document: Document; x: number; y: number; region: Rect | null };

function isElement(target: unknown): target is Element {
  return typeof target === "object" && target !== null && (target as Node).nodeType === 1;
}

function isFrame(element: Element): element is HTMLIFrameElement {
  return element.localName === "iframe" || element.localName === "frame";
}

/** The document inside an iframe, when it is of this document's origin. */
function documentIn(frame: HTMLIFrameElement): Document | null {
  try {
    return frame.contentDocument;
  } catch {
    return null;
  }
}

/** The iframe that shows `view`, when its page is of the same origin. */
function frameOf(view: Window): Element | null {
  try {
    return view.frameElement;
  } catch {
    return null;
  }
}

/** The element's parent, through a shadow root to its host and through an iframe to its element. */
function parentOf(element: Element, top: Document): Element | null {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  if (root.nodeType === 11 && "host" in root) return (root as ShadowRoot).host;
  const document = element.ownerDocument;
  return document === top ? null : frameOf(document.defaultView!);
}

/** The element's tag with its id or its first class, for the label. A generated id is left out. */
function nameOf(element: Element): string {
  const tag = element.localName;
  if (isHandWritten(element.id)) return `${tag}#${element.id}`;
  return element.classList.length ? `${tag}.${element.classList[0]}` : tag;
}

/** The modal dialog or the popover of this document that holds the element. */
function layerOf(element: Element): Element | null {
  return element.ownerDocument === document ? element.closest(":modal, :popover-open") : null;
}

class Picker {
  private active = false;
  private readonly overlay = new Overlay(document);
  private readonly documents = new Set<Document>();
  /** The element under the pointer. */
  private hovered: Element | null = null;
  /** The highlighted element: the hovered one, or an ancestor chosen with Arrow Up. */
  private current: Element | null = null;
  /** The elements that Arrow Up left, for Arrow Down to return to. */
  private trail: Element[] = [];
  private drag: Drag | null = null;
  /** Whether the copy modifier (Cmd on macOS, Ctrl on Windows/Linux) is currently held. */
  private copyHeld = false;
  /** True while displaying the brief `Copied` confirmation before ending picking. */
  private copying = false;

  constructor() {
    chrome.runtime.onMessage.addListener((command: PickerCommand, _sender, reply) => {
      if (command.type === "stop-picking") this.stop();
      else if (command.type === "pick-marked") this.pickMarked();
      else if (command.type === "walk") this.walk(command.to);
      else if (command.type === "hide-overlay") {
        this.overlay.setHidden(command.hidden);
        // answered after two frames so a screenshot taken next leaves the overlay out
        requestAnimationFrame(() => requestAnimationFrame(() => reply(true)));
        return true;
      } else if (command.type === "copy-hovered") {
        void this.copyHovered().then(reply);
        return true;
      }
      return false;
    });
  }

  start() {
    // the picker of the page around a same-origin frame serves that frame
    if (this.active || frameOf(window)) return;
    endTyping();
    this.active = true;
    this.overlay.show();
    this.attach(document);
  }

  private stop() {
    this.ending = false;
    this.copyHeld = false;
    this.copying = false;
    if (!this.active) return;
    this.active = false;
    for (const attached of this.documents) {
      for (const type of EVENTS) attached.defaultView?.removeEventListener(type, this.handle, true);
    }
    this.documents.clear();
    this.hovered = this.current = this.drag = null;
    this.trail = [];
    this.overlay.remove();
  }

  /** Listens on a document's window, ahead of the page, and on its same-origin iframes. */
  private attach(target: Document) {
    if (this.documents.has(target) || !target.defaultView) return;
    this.documents.add(target);
    for (const type of EVENTS) target.defaultView.addEventListener(type, this.handle, true);
    const visit = (root: ParentNode) => {
      for (const element of Array.from(root.querySelectorAll("*"))) {
        if (isFrame(element)) this.attachFrame(element);
        if (element.shadowRoot) visit(element.shadowRoot);
      }
    };
    visit(target);
  }

  private attachFrame(frame: HTMLIFrameElement) {
    const inside = documentIn(frame);
    if (inside) this.attach(inside);
  }

  private readonly handle = (event: Event) => {
    if (!this.active) return;
    if (event.type === "scroll" || event.type === "resize") return this.redraw();
    if (event.type === "blur") {
      if (this.copyHeld) {
        this.copyHeld = false;
        if (!this.copying) this.redraw();
      }
      return;
    }
    if (event.type === "keydown") return this.key(event as KeyboardEvent);
    if (event.type === "keyup") return this.keyUp(event as KeyboardEvent);
    const pointer = event as MouseEvent;
    switch (event.type) {
      case "pointermove":
        this.syncCopyModifier(pointer.metaKey || pointer.ctrlKey);
        return this.move(pointer);
      case "pointerover":
        this.syncCopyModifier(pointer.metaKey || pointer.ctrlKey);
        return this.hover(pointer);
      case "pointerout":
        return this.leave(pointer);
      case "pointercancel":
        this.drag = null;
        return this.redraw();
      case "pointerdown":
        if (pointer.button !== 0 || this.copying) return;
        // not prevented: that would keep the mousedown that follows from
        // firing, and preventing that one is what keeps the focus in place
        event.stopImmediatePropagation();
        this.drag = { document: this.documentOf(event), x: pointer.clientX, y: pointer.clientY, region: null };
        return;
      case "pointerup":
        if (pointer.button !== 0) return;
        this.swallow(event);
        if (this.copying) return;
        return this.release(pointer.shiftKey, pointer.metaKey || pointer.ctrlKey);
      default:
        if (pointer.button === 0) this.swallow(event);
        // the click of the pick that ends picking, kept from the page
        if (event.type === "click" && this.ending) this.end();
    }
  };

  private syncCopyModifier(held: boolean) {
    if (held === this.copyHeld) return;
    this.copyHeld = held;
    if (!this.copying) this.redraw();
  }

  private keyUp(event: KeyboardEvent) {
    if (event.key === "Meta" || event.key === "Control") {
      this.syncCopyModifier(event.metaKey || event.ctrlKey);
    }
  }

  /** whether picking ends once the click of the last pick has passed */
  private ending = false;

  /**
   * Ends picking after the click that follows the pick, so that the page
   * does not take that click, or after a moment when no click follows, as
   * after a drag.
   */
  private endAfterClick() {
    this.ending = true;
    setTimeout(() => {
      if (this.ending) this.end();
    }, 300);
  }

  /** Ends picking here, and in the tab's other frames, after a pick: the
   *  keys typed next go to the side panel's message box. */
  private end() {
    this.ending = false;
    const views = [...this.documents].flatMap((attached) => attached.defaultView ?? []);
    this.stop();
    this.send({ type: "picking-ended" });
    void typeIntoPanel(views);
  }

  /** Ends picking cleanly without forwarding subsequent keys to the side panel (used after copying). */
  private endQuiet() {
    this.stop();
    this.send({ type: "picking-ended" });
  }

  private swallow(event: Event) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  private documentOf(event: Event): Document {
    return (event.currentTarget as Window).document;
  }

  private hover(event: MouseEvent) {
    if (this.copying) return;
    const target = event.composedPath()[0];
    if (this.drag || !isElement(target) || target === this.hovered) return;
    this.hovered = target;
    this.trail = [];
    if (isFrame(target)) {
      // the pointer is inside the frame, where its own events say what is under it
      this.attachFrame(target);
      this.current = null;
    } else {
      this.current = target;
    }
    this.redraw();
  }

  private move(event: MouseEvent) {
    const drag = this.drag;
    if (!drag) return this.hover(event);
    if (this.documentOf(event) !== drag.document) return;
    const width = Math.abs(event.clientX - drag.x);
    const height = Math.abs(event.clientY - drag.y);
    if (!drag.region && Math.max(width, height) < DRAG_THRESHOLD) return;
    drag.region = { x: Math.min(event.clientX, drag.x), y: Math.min(event.clientY, drag.y), width, height };
    this.redraw();
  }

  /** Hides the highlight when the pointer leaves the document that holds it. */
  private leave(event: MouseEvent) {
    if (event.relatedTarget || this.drag) return;
    if (this.hovered?.ownerDocument !== this.documentOf(event)) return;
    this.hovered = this.current = null;
    this.trail = [];
    this.redraw();
  }

  private key(event: KeyboardEvent) {
    if (event.key === "Meta" || event.key === "Control") {
      this.syncCopyModifier(true);
      return;
    }
    if (event.key === "Escape") {
      this.swallow(event);
      this.stop();
      // the pickers of the tab's other frames end with this one
      this.send({ type: "picking-ended" });
    } else if (event.key === "ArrowUp" && this.current && !this.copying) {
      this.swallow(event);
      this.walk("parent");
    } else if (event.key === "ArrowDown" && this.current && !this.copying) {
      this.swallow(event);
      this.walk("child");
    } else if (event.key.toLowerCase() === "c" && !event.altKey && this.current && !this.copying) {
      this.swallow(event);
      const pick = elementPick(this.current, this.page(), this.frame(this.current.ownerDocument));
      void this.copyPick(pick, event.shiftKey);
    }
  }

  /** Moves the highlight to the parent, or back to the child it came from. */
  private walk(to: "parent" | "child") {
    if (!this.active || !this.current) return;
    if (to === "parent") {
      const parent = parentOf(this.current, document);
      if (!parent) return;
      this.trail.push(this.current);
      this.current = parent;
    } else {
      const child = this.trail.pop();
      if (!child) return;
      this.current = child;
    }
    this.redraw();
  }

  /**
   * Picks the region that was dragged, or the highlighted element after a
   * click. With Cmd/Ctrl held, copies the pick's Markdown context to the
   * clipboard instead of adding it to the session batch. Picking ends with
   * it, unless Shift was held to pick more.
   */
  private release(more: boolean, copy = false) {
    const drag = this.drag;
    this.drag = null;
    if (drag?.region) {
      const ignore = (element: Element) => element === this.overlay.host;
      const pick = regionPick(drag.document, drag.region, this.page(), this.frame(drag.document), ignore);
      if (copy) {
        void this.copyPick(pick, more);
        return;
      }
      this.send({ type: "picked", pick });
      if (more) this.redraw();
      else {
        this.overlay.hide();
        this.endAfterClick();
      }
    } else if (drag && this.current) {
      const pick = elementPick(this.current, this.page(), this.frame(this.current.ownerDocument));
      if (copy) {
        void this.copyPick(pick, more);
        return;
      }
      this.send({ type: "picked", pick });
      this.overlay.confirm();
      if (!more) this.endAfterClick();
    }
  }

  /** Enriches `pick` via the worker, writes its Markdown context to the clipboard, and shows `Copied`. */
  private async copyPick(pick: Pick, more: boolean): Promise<CopiedPick> {
    this.copying = true;
    const markdown = await this.enrichMarkdown(pick);
    const copied = await copyText(markdown, document);
    this.overlay.copied(copied ? "Copied to clipboard" : "Copy failed");
    setTimeout(() => {
      if (!this.active) return;
      this.copying = false;
      if (more) this.redraw();
      else this.endQuiet();
    }, COPIED_HOLD_MS);
    return { ok: true, markdown };
  }

  /** Copies the currently highlighted element when triggered from the side panel's keyboard shortcut. */
  private async copyHovered(): Promise<CopiedPick> {
    if (!this.active || !this.current || this.copying) return { ok: false };
    const pick = elementPick(this.current, this.page(), this.frame(this.current.ownerDocument));
    this.copying = true;
    const markdown = await this.enrichMarkdown(pick);
    // Try copying in the page as well; the side panel also copies from its focused document
    void copyText(markdown, document);
    this.overlay.copied("Copied to clipboard");
    setTimeout(() => {
      if (!this.active) return;
      this.copying = false;
      this.endQuiet();
    }, COPIED_HOLD_MS);
    return { ok: true, markdown };
  }

  private async enrichMarkdown(pick: Pick): Promise<string> {
    try {
      const answer = (await chrome.runtime.sendMessage({ type: "copy-pick", pick })) as CopiedPick | undefined;
      if (answer?.ok) return answer.markdown;
    } catch {
      // Fall back to local formatting without MAIN-world framework source
    }
    return formatPickMarkdown(pick);
  }

  /** Whether the extension that injected this picker is still there. */
  connected(): boolean {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  /** Picks the element that DevTools' Elements panel has selected, which
   *  the Elements pane marked in the page, and removes the mark. */
  pickMarked() {
    const element = document.querySelector(`[${INSPECTED}]`);
    if (!element) return;
    element.removeAttribute(INSPECTED);
    this.send({ type: "picked", pick: elementPick(element, this.page(), this.frame(document)) });
  }

  private page() {
    return { url: document.location.href, title: document.title };
  }

  /** The iframe that shows `inside`, for a pick in it. */
  private frame(inside: Document): Frame | undefined {
    if (inside === document) {
      // this document is itself in a frame, of a page of another origin
      return window === window.top ? undefined : { selector: null, url: document.location.href };
    }
    const selectors: string[] = [];
    for (let view: Window | null = inside.defaultView; view && view.document !== document; view = view.parent) {
      const element = frameOf(view);
      if (!element) break;
      selectors.unshift(selectorFor(element));
    }
    return { selector: selectors.join(SHADOW_JOIN), url: inside.location.href };
  }

  private send(event: PickerEvent) {
    // the extension was reloaded or removed, and this script is what is
    // left of it: Chrome throws at once rather than rejecting, and the
    // picker steps aside so that the page has its clicks again
    try {
      chrome.runtime.sendMessage(event).catch(() => this.stop());
    } catch {
      this.stop();
    }
  }

  /** Draws the region being dragged, or the highlight of the current element. */
  private redraw() {
    const hint = this.copyHeld ? COPY_HINT : "";
    if (this.drag?.region) {
      const origin = this.origin(this.drag.document);
      const { x, y, width, height } = this.drag.region;
      this.overlay.drawRegion({ x: x + origin.x, y: y + origin.y, width, height }, hint);
      return;
    }
    const element = this.current;
    if (!element?.isConnected) return this.overlay.hide();
    const box = element.getBoundingClientRect();
    const origin = this.origin(element.ownerDocument);
    const rect = { x: box.left + origin.x, y: box.top + origin.y, width: box.width, height: box.height };
    this.overlay.highlight(rect, nameOf(element), sizeOf(rect), layerOf(element), hint);
  }

  /** Where a same-origin frame's document starts in this document's viewport. */
  private origin(inside: Document): { x: number; y: number } {
    let x = 0;
    let y = 0;
    for (let view: Window | null = inside.defaultView; view && view.document !== document; view = view.parent) {
      const element = frameOf(view);
      if (!element) break;
      const box = element.getBoundingClientRect();
      const style = view.parent.getComputedStyle(element);
      x += box.left + element.clientLeft + parseFloat(style.paddingLeft);
      y += box.top + element.clientTop + parseFloat(style.paddingTop);
    }
    return { x, y };
  }
}

// one picker for each document, however often the script is injected; an
// injection to pick DevTools' selected element starts no picking
const scope = globalThis as typeof globalThis & { pinrailPicker?: Picker; pinrailPickerQuiet?: boolean };
// a picker of an earlier load of the extension has lost its connection to it
if (!scope.pinrailPicker || !scope.pinrailPicker.connected()) scope.pinrailPicker = new Picker();
if (!scope.pinrailPickerQuiet) scope.pinrailPicker.start();
scope.pinrailPickerQuiet = false;
