// A Vite plugin for development builds: after each build it writes
// dist/dev-build.json, which the extension reads to reload itself. `id`
// changes with every build; `core` changes only when the service worker,
// the picker or the manifest changed, which need the whole extension
// reloaded, where a page only needs to load again.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

const CORE = [
  "worker.js",
  "picker.js",
  "markers.js",
  "spotlight.js",
  "capture-page.js",
  "capture-relay.js",
  "manifest.json",
];

export function devBuild(outDir: string): Plugin {
  return {
    name: "pinrail-dev-build",
    apply: (_, env) => env.mode === "development",
    closeBundle() {
      const hash = createHash("sha256");
      for (const file of CORE) {
        const path = join(outDir, file);
        if (existsSync(path)) hash.update(readFileSync(path));
      }
      const build = { id: `${Date.now()}`, core: hash.digest("hex").slice(0, 16) };
      writeFileSync(join(outDir, "dev-build.json"), JSON.stringify(build));
    },
  };
}
