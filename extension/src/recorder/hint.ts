// The bar at the bottom of a page that the Record button records, which
// says that the page is being recorded and that Escape stops it. It lives
// in a closed shadow root, so the page's styles do not reach it.

const STYLES = `
  .bar {
    position: fixed;
    left: 50%;
    bottom: 16px;
    transform: translateX(-50%);
    padding: 6px 12px;
    border-radius: 8px;
    background: #1c1c1e;
    color: #e5e5ea;
    font: 12px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.35);
    white-space: nowrap;
  }
  .dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    margin-right: 6px;
    border-radius: 50%;
    background: #ef4444;
    vertical-align: 0;
  }
  kbd {
    padding: 0 4px;
    border: 1px solid #48484a;
    border-radius: 3px;
    background: #2c2c2e;
    color: #ffffff;
    font: inherit;
  }
  .sep { margin: 0 6px; color: #8e8e93; }
`;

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

export class RecordingHint {
  private host: HTMLElement | null = null;

  get shown() {
    return this.host !== null;
  }

  show() {
    if (this.host) return;
    const host = document.createElement("pinrail-recording");
    for (const [property, value] of Object.entries(HOST_STYLES)) host.style.setProperty(property, value, "important");
    const root = host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];
    const bar = document.createElement("div");
    bar.className = "bar";
    bar.setAttribute("role", "status");
    const dot = document.createElement("span");
    dot.className = "dot";
    const sep = document.createElement("span");
    sep.className = "sep";
    sep.textContent = "·";
    const kbd = document.createElement("kbd");
    kbd.textContent = "Esc";
    bar.append(dot, "Recording", sep, kbd, " stop recording");
    root.append(bar);
    document.documentElement.append(host);
    try {
      // the top layer, above the page's dialogs and popovers
      host.popover = "manual";
      host.showPopover();
    } catch {
      // the z-index still puts it above the page
    }
    this.host = host;
  }

  remove() {
    this.host?.remove();
    this.host = null;
  }

  /** Hides the bar for a screenshot, or shows it again. */
  setHidden(hidden: boolean) {
    this.host?.style.setProperty("visibility", hidden ? "hidden" : "visible", "important");
  }
}
