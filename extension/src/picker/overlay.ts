// What the picker draws over the page: the highlight of the element under
// the pointer with its label, and the rectangle of a region. It lives in a
// closed shadow root, so the page's styles do not reach it and its own do
// not reach the page.

import type { Rect } from "../shared/pick";

const STYLES = `
  .box, .region, .label { position: fixed; box-sizing: border-box; }
  .box {
    border: 2px solid #5965cb;
    border-radius: 2px;
    background: rgba(89, 101, 203, 0.14);
  }
  .box.picked { animation: picked 0.35s ease-out; }
  .box.copied, .region.copied {
    border-color: #10b981;
    background: rgba(16, 185, 129, 0.2);
  }
  @keyframes picked {
    from { background: rgba(89, 101, 203, 0.55); }
  }
  .region {
    border: 2px dashed #5965cb;
    background: rgba(89, 101, 203, 0.1);
  }
  .label {
    max-width: calc(100vw - 8px);
    padding: 2px 6px;
    border-radius: 4px;
    background: #1c1c1e;
    color: #ffffff;
    font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    box-shadow: 0 1px 4px rgba(0, 0, 0, 0.3);
  }
  .label.copied {
    background: #047857;
  }
  .label .size { margin-left: 8px; color: #b9bdf3; }
  .label .hint { margin-left: 8px; color: #6ee7b7; }
  .hint-bar {
    position: fixed;
    left: 50%;
    bottom: 16px;
    transform: translateX(-50%);
    max-width: calc(100vw - 32px);
    box-sizing: border-box;
    padding: 6px 12px;
    border-radius: 8px;
    background: #1c1c1e;
    color: #e5e5ea;
    font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .hint-bar kbd {
    padding: 0 4px;
    border: 1px solid #48484a;
    border-radius: 3px;
    background: #2c2c2e;
    color: #ffffff;
    font: inherit;
  }
  .hint-bar .sep { margin: 0 6px; color: #8e8e93; }
  [hidden] { display: none; }
`;

/** The keys the hint bar names while picking, each with what it does. */
const PICK_HINTS: [string, string][] = [
  ["Click or Enter", "pick an element"],
  ["↑ ↓", "outer or inner element"],
  ["C", "copy"],
  ["Esc", "stop picking"],
];

/** The host's own styles, set inline and important so that the page's rules do not win. */
const HOST_STYLES: Record<string, string> = {
  all: "initial",
  position: "fixed",
  top: "0",
  left: "0",
  width: "0",
  height: "0",
  overflow: "visible",
  "z-index": "2147483647",
  "pointer-events": "none",
};

const LABEL_GAP = 4;

export class Overlay {
  /** The overlay's one element in the page. */
  readonly host: HTMLElement;
  private readonly box: HTMLElement;
  private readonly region: HTMLElement;
  private readonly label: HTMLElement;
  private readonly labelName: HTMLElement;
  private readonly labelSize: HTMLElement;
  private readonly labelHint: HTMLElement;
  private readonly hintBar: HTMLElement;
  /** The dialog or popover that the overlay was last raised above. */
  private raisedOver: Element | null = null;

  constructor(private readonly document: Document) {
    this.host = document.createElement("pinrail-picker");
    for (const [property, value] of Object.entries(HOST_STYLES)) {
      this.host.style.setProperty(property, value, "important");
    }
    const root = this.host.attachShadow({ mode: "closed" });
    // a constructed style sheet, which the page's content security policy does not block
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];

    const part = (name: string, parent: ParentNode = root) => {
      const element = document.createElement(parent === root ? "div" : "span");
      element.className = name;
      parent.append(element);
      return element;
    };
    this.box = part("box");
    this.region = part("region");
    this.label = part("label");
    this.labelName = part("name", this.label);
    this.labelSize = part("size", this.label);
    this.labelHint = part("hint", this.label);
    this.hintBar = part("hint-bar");
    this.hintBar.setAttribute("role", "status");
    PICK_HINTS.forEach(([key, action], index) => {
      if (index) part("sep", this.hintBar).textContent = "·";
      const kbd = document.createElement("kbd");
      kbd.textContent = key;
      this.hintBar.append(kbd, ` ${action}`);
    });
    this.hide();
  }

  /** Adds the overlay to the page, above everything else in it. */
  show() {
    this.host.style.removeProperty("visibility");
    this.document.documentElement.append(this.host);
    this.raise(null);
  }

  /** Temporarily hides the overlay for a clean screenshot, or shows it again. */
  setHidden(hidden: boolean) {
    this.host.style.setProperty("visibility", hidden ? "hidden" : "visible", "important");
  }

  remove() {
    this.host.remove();
    this.hide();
  }

  /**
   * Draws the highlight at `rect`, in the viewport's coordinates, with the
   * element's name and size in the label. `layer` is the modal dialog or
   * popover that holds the element, if one does.
   */
  highlight(rect: Rect, name: string, size: string, layer: Element | null = null, hint = "") {
    this.box.classList.remove("copied");
    this.region.classList.remove("copied");
    this.label.classList.remove("copied");
    this.region.hidden = true;
    this.draw(this.box, rect);
    this.describe(rect, name, size, hint);
    if (layer !== this.raisedOver) this.raise(layer);
  }

  /** Flashes the highlight, to confirm a pick. */
  confirm() {
    this.box.classList.remove("picked");
    // reading the box's size restarts the animation
    void this.box.offsetWidth;
    this.box.classList.add("picked");
  }

  /** Highlights the selection in emerald and shows a `Copied` confirmation badge. */
  copied(name = "Copied to clipboard") {
    if (!this.box.hidden) this.box.classList.add("copied");
    if (!this.region.hidden) this.region.classList.add("copied");
    this.label.classList.add("copied");
    this.labelName.textContent = name;
    this.labelSize.textContent = "";
    this.labelHint.textContent = "";
    this.label.hidden = false;
  }

  /** Draws a region's rectangle, in the viewport's coordinates, with its size. */
  drawRegion(rect: Rect, hint = "") {
    this.box.classList.remove("copied");
    this.region.classList.remove("copied");
    this.label.classList.remove("copied");
    this.box.hidden = true;
    this.draw(this.region, rect);
    this.describe(rect, "Region", sizeOf(rect), hint);
  }

  hide() {
    this.box.classList.remove("picked", "copied");
    this.region.classList.remove("copied");
    this.label.classList.remove("copied");
    this.box.hidden = true;
    this.region.hidden = true;
    this.label.hidden = true;
  }

  private draw(element: HTMLElement, rect: Rect) {
    element.hidden = false;
    element.style.left = `${rect.x}px`;
    element.style.top = `${rect.y}px`;
    element.style.width = `${rect.width}px`;
    element.style.height = `${rect.height}px`;
  }

  /** Puts the label above the rectangle, or below or inside it where there is no room. */
  private describe(rect: Rect, name: string, size: string, hint = "") {
    const view = this.document.defaultView!;
    this.labelName.textContent = name;
    this.labelSize.textContent = size;
    this.labelHint.textContent = hint;
    this.label.hidden = false;
    const { offsetWidth: width, offsetHeight: height } = this.label;
    let top = rect.y - height - LABEL_GAP;
    if (top < LABEL_GAP) top = rect.y + rect.height + LABEL_GAP;
    if (top + height > view.innerHeight - LABEL_GAP) top = Math.max(rect.y, 0) + LABEL_GAP;
    const left = Math.max(LABEL_GAP, Math.min(rect.x, view.innerWidth - width - LABEL_GAP));
    this.label.style.left = `${left}px`;
    this.label.style.top = `${top}px`;
  }

  /**
   * Shows the host as a popover, which puts it in the browser's top layer.
   * A modal dialog or a popover of the page that opens later covers it, so
   * the host is shown again when the pointer is over one.
   */
  private raise(layer: Element | null) {
    this.raisedOver = layer;
    try {
      this.host.popover = "manual";
      if (this.host.matches(":popover-open")) this.host.hidePopover();
      this.host.showPopover();
    } catch {
      // without the top layer, the z-index still puts it above the page
    }
  }
}

/** A rectangle's size as the label shows it. */
export function sizeOf(rect: Rect): string {
  return `${Math.round(rect.width)} × ${Math.round(rect.height)}`;
}
