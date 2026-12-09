import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { devBuild } from "./devBuild";
import { ghosttyWasm } from "./ghosttyWasm";

/** A path in this folder. */
const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

// The extension's pages and its service worker, built into dist/, which
// the browser loads as an unpacked extension. The manifest is copied from
// public/. Each entry keeps a fixed name, since the manifest names them.
export default defineConfig(({ mode }) => ({
  plugins: [react(), devBuild(here("dist")), ghosttyWasm(here("dist"))],
  // the client, the terminal and the Markdown renderer the app's window
  // uses, from their sources, with their imports of React, markdown-it and
  // highlight.js resolved here
  resolve: {
    alias: {
      "@pinrail/agent-icons": here("../packages/agent-icons/src/index.tsx"),
      "@pinrail/client": here("../packages/client/src/index.ts"),
      "@pinrail/markdown": here("../packages/markdown/src/index.ts"),
      "@pinrail/terminal": here("../packages/terminal/src"),
      "@pinrail/thread": here("../packages/thread/src/index.ts"),
    },
    dedupe: ["react", "react-dom", "lucide-react", "markdown-it", "@highlightjs/cdn-assets"],
  },
  build: {
    outDir: "dist",
    // a development build rebuilds in place, beside the picker's build
    emptyOutDir: mode !== "development",
    target: "chrome118",
    modulePreload: false,
    rollupOptions: {
      input: {
        worker: here("src/worker/index.ts"),
        panel: here("panel.html"),
        options: here("options.html"),
        devtools: here("devtools.html"),
        "elements-pane": here("elements-pane.html"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
  test: { include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"] },
}));
