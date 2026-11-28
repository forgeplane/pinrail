// Light capture, in the extension's world: takes what the script in the
// page's world caught and sends it to the service worker, a tenth of a
// second at a time, with the page's navigation and load as markers.

const scope = globalThis as typeof globalThis & { pinrailRelay?: boolean };

if (!scope.pinrailRelay) {
  scope.pinrailRelay = true;
  const waiting: Record<string, unknown>[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let gone = false;

  const flush = () => {
    timer = undefined;
    if (gone || waiting.length === 0) return;
    const entries = waiting.splice(0);
    try {
      chrome.runtime.sendMessage({ type: "page-console", entries }).catch(() => {});
    } catch {
      // the extension was reloaded or removed: this script is what is left of it
      gone = true;
    }
  };
  const push = (entry: Record<string, unknown>) => {
    waiting.push(entry);
    timer ??= setTimeout(flush, 100);
  };

  document.addEventListener("pinrail:console", (event) => {
    try {
      push(JSON.parse((event as CustomEvent<string>).detail) as Record<string, unknown>);
    } catch {
      // not ours
    }
  });
  push({ kind: "navigation", level: "info", text: `Navigated to ${location.href}`, at: Date.now() });
  addEventListener("load", () =>
    push({ kind: "load", level: "info", text: "The page finished loading", at: Date.now() }),
  );
}

export {};
