// Watching whether the Pinrail app answers while the side panel is open,
// so that the panel shows the app as offline when it quits and finds it
// again when it starts.

import { probe as probeApp, type Probe } from "./app";

/** How often the app is probed, in milliseconds. */
export const WATCH_EVERY = 5_000;

/**
 * Probes the app every few seconds, and calls `changed` each time it stops
 * or starts answering, starting from `up`. Returns a function that stops
 * the probing.
 */
export function watchApp(options: {
  up: boolean;
  port: () => Promise<number>;
  changed: () => void;
  probe?: (port: number) => Promise<Probe>;
}): () => void {
  const probe = options.probe ?? ((port: number) => probeApp(port));
  let up = options.up;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const next = () => {
    timer = setTimeout(async () => {
      const found = await probe(await options.port());
      if (stopped) return;
      if (found.ok !== up) {
        up = found.ok;
        options.changed();
      }
      next();
    }, WATCH_EVERY);
  };
  next();

  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
