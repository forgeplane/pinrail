// In-page spotlight for "Follow agent": outlines the element an agent is
// reading or acting on with a floating label, smoothly scrolls off-screen
// targets into view, and fades out once the agent moves on. Lives in a
// closed shadow root in the browser's top layer with `aria-hidden="true"`,
// so page styles cannot disturb it and accessibility reads ignore it.

import { SPOTLIGHT_HOLD_MS, type SpotlightCommand } from "../shared/spotlight";

declare global {
  interface Window {
    __pinrailSpotlight?: Spotlight;
  }
}

const FADE_MS = 280;
const LABEL_GAP = 6;

const STYLES = `
  .box, .pill {
    position: fixed;
    box-sizing: border-box;
    pointer-events: none;
    transition: opacity ${FADE_MS}ms ease;
  }
  .box {
    border: 2px solid #10b981;
    border-radius: 4px;
    background: rgba(16, 185, 129, 0.1);
    box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.92), 0 0 12px rgba(16, 185, 129, 0.28);
    animation: pinrail-spotlight-in 260ms ease-out;
  }
  .pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: calc(100vw - 16px);
    padding: 3px 9px 3px 7px;
    border: 1px solid rgba(16, 185, 129, 0.55);
    border-radius: 999px;
    background: #14171a;
    color: #ffffff;
    font: 500 12px/1.35 system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
    box-shadow: 0 2px 10px rgba(0, 0, 0, 0.28);
    animation: pinrail-spotlight-in 200ms ease-out;
  }
  .dot {
    flex: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #10b981;
    animation: pinrail-spotlight-pulse 1.2s ease-in-out infinite;
  }
  .text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fading { opacity: 0; }
  [hidden] { display: none !important; }
  @keyframes pinrail-spotlight-in {
    from { opacity: 0; transform: scale(0.985); }
    to { opacity: 1; transform: scale(1); }
  }
  @keyframes pinrail-spotlight-pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.45; }
  }
  @media (prefers-reduced-motion: reduce) {
    .box, .pill, .dot { animation: none; }
    .box, .pill { transition: none; }
  }
`;

const HOST_STYLES: Record<string, string> = {
  all: "initial",
  position: "fixed",
  top: "0",
  left: "0",
  width: "0",
  height: "0",
  overflow: "visible",
  "z-index": "2147483645",
  "pointer-events": "none",
};

/** Resolves a selector, piercing shadow roots joined with `>>>`. */
function findElement(selector: string): Element | null {
  let root: ParentNode = document;
  let found: Element | null = null;
  for (const part of selector.split(">>>").map((p) => p.trim())) {
    if (!part) return null;
    try {
      found = root.querySelector(part);
    } catch {
      return null;
    }
    if (!found) return null;
    root = found.shadowRoot ?? found;
  }
  return found;
}

class Spotlight {
  private readonly host = document.createElement("pinrail-spotlight");
  private readonly box = document.createElement("div");
  private readonly pill = document.createElement("div");
  private readonly text = document.createElement("span");
  private target: Element | null = null;
  private holdTimer: number | undefined;
  private fadeTimer: number | undefined;
  private frame = 0;

  constructor() {
    this.host.setAttribute("aria-hidden", "true");
    for (const [property, value] of Object.entries(HOST_STYLES)) {
      this.host.style.setProperty(property, value, "important");
    }
    const root = this.host.attachShadow({ mode: "closed" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];

    this.box.className = "box";
    this.pill.className = "pill";
    const dot = document.createElement("span");
    dot.className = "dot";
    this.text.className = "text";
    this.pill.append(dot, this.text);
    root.append(this.box, this.pill);

    addEventListener("scroll", () => this.reposition(), { capture: true, passive: true });
    addEventListener("resize", () => this.reposition());
  }

  show(label: string, selector: string | null, durationMs = SPOTLIGHT_HOLD_MS) {
    this.stopTimers();
    this.target = selector ? findElement(selector) : null;
    this.host.dataset.label = label;
    this.host.dataset.selector = selector ?? "";
    this.text.textContent = label;

    this.box.classList.remove("fading");
    this.pill.classList.remove("fading");
    if (!this.host.isConnected) document.documentElement.append(this.host);
    this.raise();

    if (this.target) {
      const rect = this.target.getBoundingClientRect();
      const offScreen =
        (rect.width > 0 || rect.height > 0) &&
        (rect.bottom <= 0 || rect.top >= innerHeight || rect.right <= 0 || rect.left >= innerWidth);
      if (offScreen) {
        const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
        try {
          this.target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "center", inline: "nearest" });
        } catch {
          // detached or non-scrollable element
        }
      }
    }

    this.place();
    this.holdTimer = window.setTimeout(() => {
      this.box.classList.add("fading");
      this.pill.classList.add("fading");
      this.fadeTimer = window.setTimeout(() => this.clear(), FADE_MS);
    }, durationMs);
  }

  /** Immediately removes the spotlight; answers whether it was visible on screen. */
  clear(): boolean {
    this.stopTimers();
    cancelAnimationFrame(this.frame);
    this.target = null;
    const wasConnected = this.host.isConnected;
    if (wasConnected) this.host.remove();
    return wasConnected;
  }

  private stopTimers() {
    clearTimeout(this.holdTimer);
    clearTimeout(this.fadeTimer);
    this.holdTimer = undefined;
    this.fadeTimer = undefined;
  }

  private reposition() {
    if (!this.host.isConnected) return;
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.place());
  }

  private place() {
    if (!this.host.isConnected) return;
    const rect = this.target?.isConnected ? this.target.getBoundingClientRect() : null;
    const hasRect = rect !== null && (rect.width > 0 || rect.height > 0);
    if (hasRect) {
      this.box.hidden = false;
      this.box.style.left = `${rect.left}px`;
      this.box.style.top = `${rect.top}px`;
      this.box.style.width = `${rect.width}px`;
      this.box.style.height = `${rect.height}px`;
      this.pill.hidden = false;
      const { offsetWidth: width, offsetHeight: height } = this.pill;
      let top = rect.top - height - LABEL_GAP;
      if (top < LABEL_GAP) top = rect.bottom + LABEL_GAP;
      if (top + height > innerHeight - LABEL_GAP)
        top = Math.max(LABEL_GAP, Math.min(rect.top + LABEL_GAP, innerHeight - height - LABEL_GAP));
      const left = Math.max(LABEL_GAP, Math.min(rect.left, innerWidth - width - LABEL_GAP));
      this.pill.style.left = `${left}px`;
      this.pill.style.top = `${top}px`;
    } else {
      this.box.hidden = true;
      this.pill.hidden = false;
      const { offsetWidth: width } = this.pill;
      this.pill.style.left = `${Math.max(LABEL_GAP, Math.round((innerWidth - width) / 2))}px`;
      this.pill.style.top = "12px";
    }
  }

  private raise() {
    try {
      this.host.popover = "manual";
      if (this.host.matches(":popover-open")) this.host.hidePopover();
      this.host.showPopover();
    } catch {
      // z-index fallback keeps the spotlight above page content
    }
  }
}

if (!window.__pinrailSpotlight) {
  const spotlight = new Spotlight();
  window.__pinrailSpotlight = spotlight;
  chrome.runtime.onMessage.addListener((command: SpotlightCommand, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (command.type === "show-spotlight") {
      spotlight.show(command.label, command.selector, command.durationMs);
      return false;
    }
    if (command.type === "clear-spotlight") {
      const wasVisible = spotlight.clear();
      if (wasVisible) {
        // answered after repaint so a screenshot taken next leaves the spotlight out
        requestAnimationFrame(() => requestAnimationFrame(() => reply(true)));
        return true;
      }
      reply(false);
      return false;
    }
    return false;
  });
}
