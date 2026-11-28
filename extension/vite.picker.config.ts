import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { devBuild } from "./devBuild";

// The picker, built after the pages into the same dist/. The browser runs
// an injected content script as a classic script, so the picker is one
// file with no imports, wrapped in a function to keep its names to itself.
export default defineConfig({
  publicDir: false,
  plugins: [devBuild(fileURLToPath(new URL("dist", import.meta.url)))],
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "chrome118",
    rollupOptions: {
      input: fileURLToPath(new URL("src/picker/index.ts", import.meta.url)),
      output: { format: "iife", entryFileNames: "picker.js" },
    },
  },
});
