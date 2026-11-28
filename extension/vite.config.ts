import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { devBuild } from "./devBuild";

/** A path in this folder. */
const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

// The extension's pages and its service worker, built into dist/, which
// the browser loads as an unpacked extension. The manifest is copied from
// public/. Each entry keeps a fixed name, since the manifest names them.
export default defineConfig(({ mode }) => ({
  plugins: [react(), devBuild(here("dist"))],
  // the client the app's window uses, from its sources
  resolve: { alias: { "@pinrail/client": here("../packages/client/src/index.ts") } },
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
