import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { devBuild } from "./devBuild";

// The markers of sent picks, built like the picker: one classic script
// with no imports, injected into a tab.
export default defineConfig({
  publicDir: false,
  plugins: [devBuild(fileURLToPath(new URL("dist", import.meta.url)))],
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "chrome118",
    rollupOptions: {
      input: fileURLToPath(new URL("src/markers/index.ts", import.meta.url)),
      output: { format: "iife", entryFileNames: "markers.js" },
    },
  },
});
