import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// The extension's pages and its service worker, built into dist/, which
// the browser loads as an unpacked extension. The manifest is copied from
// public/. Each entry keeps a fixed name, since the manifest names them.
export default defineConfig({
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "chrome118",
    modulePreload: false,
    rollupOptions: {
      input: {
        worker: fileURLToPath(new URL("src/worker/index.ts", import.meta.url)),
        panel: fileURLToPath(new URL("panel.html", import.meta.url)),
        options: fileURLToPath(new URL("options.html", import.meta.url)),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
  test: { include: ["tests/**/*.test.ts"] },
});
