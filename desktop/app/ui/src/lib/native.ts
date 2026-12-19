// Routes the app sends the shell to: from the tray, the shortcut, a deep
// link or a notification. A route sent before the shell was listening is
// picked up at start. Outside the app this does nothing.

import { useEffect } from "react";
import { useNavigate } from "react-router";
import { api, inTauri } from "../api/client";
import type { Review } from "../api/types";
import { useSettings } from "../state/settings";
import { reviewPath, sessionOf, sessionPath } from "./url";
import { useLatest } from "./useLatest";

const OPEN_EVENT = "pinrail:open";

/** On macOS the app draws its own title bar; the traffic lights overlay the top-left. */
export const overlayTitleBar = inTauri() && /Mac/i.test(navigator.platform);
const COMMAND_EVENT = "pinrail:command";

/**
 * Places the title bar's controls beside the window's buttons, where the
 * app measured them: their size and spacing differ between macOS versions.
 * The stylesheet's defaults stand until then, and wherever the app cannot
 * measure them.
 */
export async function placeWindowButtons() {
  if (!overlayTitleBar) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const buttons = await invoke<{ end: number; middle: number } | null>("window_buttons");
    if (!buttons) return;
    const root = document.documentElement.style;
    root.setProperty("--window-buttons-end", `${buttons.end}px`);
    root.setProperty("--window-buttons-middle", `${buttons.middle}px`);
  } catch (error) {
    console.error("the window's buttons could not be measured", error);
  }
}

/** Closes the app's window as its close button does. Outside the app this
 *  does nothing. */
export async function closeWindow() {
  if (!inTauri()) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("close_window");
}

/** The scheme of a link this app will follow. */
export const EXTERNAL = /^(https?|mailto):/i;

/**
 * This machine's own addresses, where the app's server and plugin files
 * live, and any IPv6 literal: one can spell a loopback address in many
 * ways, such as [::ffff:127.0.0.1], and a view has no need for them.
 */
const LOOPBACK = /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[.*\])$/i;

/** A link the app opens in the outside world: not one back into this machine. */
export function followable(url: string): boolean {
  if (!EXTERNAL.test(url)) return false;
  try {
    return !LOOPBACK.test(new URL(url).hostname);
  } catch {
    return false;
  }
}

/** Opens a link outside the app: the system browser, or the mail client. */
export function openExternal(url: string) {
  if (followable(url)) openInBrowser(url);
}

/**
 * Opens a link from the agent's own text, which can lead to this machine: an
 * agent runs here, and a dev server is a common thing for it to link to. A
 * plugin's view is sandboxed, so its links go through `openExternal`.
 */
export function openAgentLink(url: string) {
  if (EXTERNAL.test(url)) openInBrowser(url);
}

/** Shows a file in its folder, in Finder or the system's file manager. */
export function revealFile(path: string) {
  if (!inTauri()) return;
  import("@tauri-apps/plugin-opener").then(({ revealItemInDir }) => revealItemInDir(path)).catch(() => {});
}

function openInBrowser(url: string) {
  if (!inTauri()) {
    window.open(url, "_blank", "noreferrer");
    return;
  }
  import("@tauri-apps/plugin-opener").then(({ openUrl }) => openUrl(url)).catch(() => window.open(url, "_blank"));
}

/** Inside the app a link to the outside world opens in the system browser. */
export function useExternalLinks() {
  useEffect(() => {
    if (!inTauri()) return;
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || event.defaultPrevented) return;
      const url = anchor.href;
      if (!EXTERNAL.test(url) || anchor.target !== "_blank") return;
      event.preventDefault();
      openExternal(url);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
}

/** Where a link to a review leads: questions and a feedback report to their
 *  session's page, at them, and any other review where the person opens
 *  reviews. */
export function reviewDestination(
  review: Review,
  openIn: "panel" | "page",
): { path: string; state?: { question: string } } {
  const session = review.kind !== "review" ? sessionOf(review) : null;
  if (session) return { path: sessionPath(session), state: { question: review.id } };
  return { path: reviewPath(review.id, openIn) };
}

export function useNativeRoutes() {
  // react-router hands out a new navigate on every change of page: read it
  // through a ref, so the listener and the saved route are taken once per
  // mount, not again after every navigation
  const navigate = useNavigate();
  const navigateRef = useLatest(navigate);
  // open a review's route in the place set for the inbox
  const { settings } = useSettings();
  const openInRef = useLatest(settings.inbox.open_in);
  useEffect(() => {
    if (!inTauri()) return;
    let cancelled = false;
    let unlisten: (() => void) | undefined;
    (async () => {
      const [{ listen }, { invoke }] = await Promise.all([
        import("@tauri-apps/api/event"),
        import("@tauri-apps/api/core"),
      ]);
      const go = (route: string) => {
        const review = route.match(/^\/reviews\/([^/?#]+)$/)?.[1];
        if (review) {
          const id = decodeURIComponent(review);
          // a question opens in its session, which only the review says
          api.getReview(id).then(
            (found) => {
              const { path, state } = reviewDestination(found, openInRef.current);
              navigateRef.current(path, { state });
            },
            () => navigateRef.current(reviewPath(id, openInRef.current)),
          );
        } else if (route) navigateRef.current(route);
      };
      // the app also saves each route for a shell not listening yet; one
      // that arrived here is taken, so it cannot come back later
      const stopOpen = await listen<string>(OPEN_EVENT, (event) => {
        go(event.payload);
        void invoke("take_pending_route").catch(() => {});
      });
      // menu accelerators arrive as commands and are re-issued as a DOM
      // event, so the shell handles them like its own shortcuts
      const stopCommand = await listen<string>(COMMAND_EVENT, (event) => {
        window.dispatchEvent(new CustomEvent(COMMAND_EVENT, { detail: event.payload }));
      });
      const stop = () => {
        stopOpen();
        stopCommand();
      };
      if (cancelled) {
        stop();
        return;
      }
      unlisten = stop;
      const pending = await invoke<string | null>("take_pending_route");
      if (pending && !cancelled) go(pending);
    })();
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [navigateRef, openInRef]);
}
