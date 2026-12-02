// Actions that call the core and must not run twice at once, as when a
// button is clicked twice before the first call answers. A click on an
// action that is still running is ignored, and its button can show it.

import { useCallback, useRef, useState } from "react";

export function useBusy() {
  // read at once, before a render could disable the button
  const running = useRef(new Set<string>());
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const run = useCallback(async (key: string, action: () => Promise<void>) => {
    if (running.current.has(key)) return;
    running.current.add(key);
    setBusy(new Set(running.current));
    try {
      await action();
    } finally {
      running.current.delete(key);
      setBusy(new Set(running.current));
    }
  }, []);
  return { isBusy: (key: string) => busy.has(key), run };
}
