import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { devBuild } from "./devBuild";

// The scripts the worker injects into a tab, each built on its own as one
// classic script with no imports, wrapped in a function to keep its names
// to itself: SCRIPT names which, as `src/<SCRIPT>/index.ts` or a file.
const SCRIPTS: Record<string, string> = {
  picker: "src/picker/index.ts",
  markers: "src/markers/index.ts",
  spotlight: "src/spotlight/index.ts",
  "capture-page": "src/capture/page.ts",
  "capture-relay": "src/capture/relay.ts",
  source: "src/source/page.ts",
  recorder: "src/recorder/index.ts",
  a11y: "src/a11y/index.ts",
};
const script = process.env.SCRIPT ?? "picker";
if (!SCRIPTS[script]) throw new Error(`SCRIPT must be one of ${Object.keys(SCRIPTS).join(", ")}`);

export default defineConfig({
  publicDir: false,
  plugins: [devBuild(fileURLToPath(new URL("dist", import.meta.url)))],
  // a11y.js carries axe-core, whose licence asks for its notice in every copy
  esbuild: { legalComments: "inline" },
  build: {
    outDir: "dist",
    emptyOutDir: false,
    target: "chrome118",
    // axe-core makes a11y.js large, and an injected script cannot be split
    chunkSizeWarningLimit: 1024,
    rollupOptions: {
      input: fileURLToPath(new URL(SCRIPTS[script], import.meta.url)),
      output: { format: "iife", entryFileNames: `${script}.js` },
    },
  },
});
