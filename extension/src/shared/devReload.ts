// In a development build (`npm run dev`), the extension follows the build:
// a page loads again when anything was rebuilt, and the whole extension
// reloads when its service worker, picker or manifest changed. A release
// build leaves this out.

type Build = { id: string; core: string };

async function current(): Promise<Build | null> {
  try {
    const response = await fetch(chrome.runtime.getURL("dev-build.json"), { cache: "no-store" });
    return response.ok ? ((await response.json()) as Build) : null;
  } catch {
    return null;
  }
}

/** Reloads the page, or the extension, after each rebuild. */
export function reloadOnRebuild({ page }: { page: boolean }) {
  if (import.meta.env.MODE !== "development") return;
  let seen: Build | null = null;
  setInterval(async () => {
    const build = await current();
    if (!build) return;
    if (seen && build.id !== seen.id) {
      if (build.core !== seen.core) chrome.runtime.reload();
      else if (page) location.reload();
    }
    seen = build;
  }, 1000);
}
