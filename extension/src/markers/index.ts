// The numbered markers of the picks sent from this page, which stay over
// their elements after sending so the person sees what they asked about and
// can check it again. Each marker follows its element by its selector, as
// the page scrolls, changes or reloads; a pick whose selector matches
// nothing is lost. The worker injects this script and sets the markers.
// Like the picker's overlay, it lives in a closed shadow root.

import type { MarkerCommand, Located, Marker } from "../shared/markers";

declare global {
  interface Window {
    __pinrailMarkers?: Markers;
  }
}

const STYLES = `
  .outline, .badge { position: fixed; box-sizing: border-box; pointer-events: none; }
  .outline {
    border: 2px dashed #5965cb; border-radius: 3px;
    box-shadow: 0 0 0 1px #ffffff, inset 0 0 0 1px #ffffff;
  }
  .badge {
    width: 20px; height: 20px; margin: -10px 0 0 -10px; border-radius: 50%;
    background: #5965cb; color: #ffffff; display: grid; place-items: center;
    font: 600 11px/1 system-ui, sans-serif;
    box-shadow: 0 0 0 1.5px #ffffff, 0 1px 4px rgba(0, 0, 0, 0.35);
    opacity: 0.85;
  }
  .flash {
    position: fixed; box-sizing: border-box; pointer-events: none;
    border: 2px solid #5965cb; border-radius: 4px; background: rgba(89, 101, 203, 0.18);
    animation: flash 1.2s ease-out forwards;
  }
  @keyframes flash { 0%, 40% { opacity: 1; } 100% { opacity: 0; } }
`;

/** The element `selector` names, through shadow roots joined with ` >>> `. */
function find(selector: string): Element | null {
  let root: ParentNode = document;
  let element: Element | null = null;
  for (const part of selector.split(" >>> ")) {
    try {
      element = root.querySelector(part);
    } catch {
      return null;
    }
    if (!element) return null;
    root = element.shadowRoot ?? element;
  }
  return element;
}

class Markers {
  private readonly host = document.createElement("pinrail-markers");
  private readonly root = this.host.attachShadow({ mode: "closed" });
  private markers: Marker[] = [];
  private frame = 0;
  private readonly observer = new MutationObserver(() => this.later());

  private readonly onUpdate = () => this.later();

  constructor() {
    this.host.setAttribute(
      "style",
      "all: initial !important; position: fixed !important; top: 0 !important; left: 0 !important; z-index: 2147483646 !important; pointer-events: none !important;",
    );
    const style = document.createElement("style");
    style.textContent = STYLES;
    this.root.append(style);
    addEventListener("scroll", this.onUpdate, { capture: true, passive: true });
    addEventListener("resize", this.onUpdate);
  }

  /** Whether the extension that injected these markers is still connected. */
  connected(): boolean {
    try {
      return Boolean(chrome.runtime?.id);
    } catch {
      return false;
    }
  }

  /** Tears down listeners, observer, and host element (used after extension reload). */
  dispose() {
    cancelAnimationFrame(this.frame);
    removeEventListener("scroll", this.onUpdate, true);
    removeEventListener("resize", this.onUpdate);
    this.observer.disconnect();
    this.host.remove();
    this.markers = [];
  }

  set(markers: Marker[]) {
    this.markers = markers;
    if (markers.length) {
      if (!this.host.isConnected) document.documentElement.append(this.host);
      this.observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    } else {
      this.host.remove();
      this.observer.disconnect();
    }
    this.draw();
  }

  /** Hides the markers, as for a screenshot, or shows them again. */
  hide(hidden: boolean) {
    this.host.style.setProperty("visibility", hidden ? "hidden" : "visible", "important");
  }

  /** Where each marker's pick is in the viewport now, or that it is lost. */
  locate(): Located {
    return {
      viewport: { width: innerWidth, height: innerHeight },
      device_pixel_ratio: devicePixelRatio,
      picks: this.markers.map((m) => {
        const rect = this.rectOf(m);
        return {
          number: m.number,
          rect: rect ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height } : null,
          lost: rect === null,
        };
      }),
    };
  }

  /** Scrolls the pick into view and flashes it. Answers whether the page has it. */
  show(marker: Marker): boolean {
    if (!this.host.isConnected) document.documentElement.append(this.host);
    const element = marker.selector ? find(marker.selector) : null;
    if (marker.selector && !element) return false;
    if (element) element.scrollIntoView({ block: "center", behavior: "instant" });
    else scrollTo({ top: marker.rect.y - innerHeight / 2 + marker.rect.height / 2, behavior: "instant" });
    const rect = this.rectOf(marker)!;
    const flash = document.createElement("div");
    flash.className = "flash";
    Object.assign(flash.style, {
      left: `${rect.left - 3}px`,
      top: `${rect.top - 3}px`,
      width: `${rect.width + 6}px`,
      height: `${rect.height + 6}px`,
    });
    this.root.append(flash);
    setTimeout(() => {
      flash.remove();
      if (!this.markers.length) this.host.remove();
    }, 1_300);
    return true;
  }

  private rectOf(marker: Marker): DOMRect | null {
    if (marker.selector) {
      const element = find(marker.selector);
      return element ? element.getBoundingClientRect() : null;
    }
    const r = marker.rect;
    return new DOMRect(r.x - scrollX, r.y - scrollY, r.width, r.height);
  }

  private later() {
    if (!this.connected()) {
      this.dispose();
      return;
    }
    cancelAnimationFrame(this.frame);
    this.frame = requestAnimationFrame(() => this.draw());
  }

  private draw() {
    if (!this.connected()) {
      this.dispose();
      return;
    }
    for (const old of this.root.querySelectorAll(".outline, .badge")) old.remove();
    for (const marker of this.markers) {
      const rect = this.rectOf(marker);
      if (!rect) continue;
      // Do not draw off-screen markers or clamp their badges to the viewport edge
      if (
        rect.width <= 0 ||
        rect.height <= 0 ||
        rect.right <= 0 ||
        rect.bottom <= 0 ||
        rect.left >= innerWidth ||
        rect.top >= innerHeight
      ) {
        continue;
      }
      const outline = document.createElement("div");
      outline.className = "outline";
      Object.assign(outline.style, {
        left: `${rect.left}px`,
        top: `${rect.top}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      });
      const badge = document.createElement("div");
      badge.className = "badge";
      badge.textContent = String(marker.number);
      const badgeLeft = Math.max(10, Math.min(innerWidth - 10, rect.left));
      const badgeTop = Math.max(10, Math.min(innerHeight - 10, rect.top));
      Object.assign(badge.style, { left: `${badgeLeft}px`, top: `${badgeTop}px` });
      this.root.append(outline, badge);
    }
  }
}

if (!window.__pinrailMarkers || !window.__pinrailMarkers.connected()) {
  window.__pinrailMarkers?.dispose();
  // Remove any orphaned marker hosts left behind by an earlier load of the extension
  for (const stale of document.querySelectorAll("pinrail-markers")) stale.remove();
  const markers = new Markers();
  window.__pinrailMarkers = markers;
  chrome.runtime.onMessage.addListener((command: MarkerCommand, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (command.type === "set-markers") markers.set(command.markers);
    else if (command.type === "locate-markers") reply(markers.locate());
    else if (command.type === "show-pick") reply(markers.show(command.marker));
    else if (command.type === "hide-markers") {
      markers.hide(command.hidden);
      // answered after the page drew it, so a screenshot taken next leaves the markers out
      requestAnimationFrame(() => requestAnimationFrame(() => reply(true)));
      return true;
    }
    return false;
  });
}
