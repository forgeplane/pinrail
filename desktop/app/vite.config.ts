import { defineConfig, searchForWorkspaceRoot } from "vite";
import react from "@vitejs/plugin-react";
import license from "rollup-plugin-license";
import { readFileSync } from "node:fs";
import path from "node:path";

/** The licences a bundled npm package may carry: deny.toml's list, for the UI. */
const ALLOWED = [
  "0BSD",
  "Apache-2.0",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "BlueOak-1.0.0",
  "CC0-1.0",
  "ISC",
  "MIT",
  "MIT-0",
  "MPL-2.0",
  "Unicode-3.0",
  "Unlicense",
  "Zlib",
];

// The app's side of the plugin protocol, from the SDK package beside the app.
const host = path.resolve(__dirname, "..", "..", "sdk", "host");
// The packages the app shares with the browser extension, as their sources.
const packages = path.resolve(__dirname, "..", "..", "packages");
/** What the packages import from the app's dependencies. */
export const SHARED = [
  "react",
  "react-dom",
  "@xterm/xterm",
  "@xterm/addon-clipboard",
  "@xterm/addon-search",
  "@xterm/addon-unicode11",
  "@xterm/addon-web-links",
  "@xterm/addon-webgl",
  "lucide-react",
  "@fontsource/jetbrains-mono",
  "markdown-it",
  "@highlightjs/cdn-assets",
];

// The UI lives in ui/; Tauri loads the built files from dist/. A production
// build also records every npm package that ends up in the bundle, with its
// licence text, in notices/npm.json for scripts/build-notices.mjs, and fails
// on a package under a licence outside ALLOWED.
export default defineConfig({
  root: "ui",
  resolve: {
    alias: {
      "pinrail-sdk/host": path.join(host, "host.js"),
      "@pinrail/agent-icons": path.join(packages, "agent-icons", "src", "index.tsx"),
      "@pinrail/client": path.join(packages, "client", "src", "index.ts"),
      "@pinrail/markdown": path.join(packages, "markdown", "src", "index.ts"),
      "@pinrail/terminal": path.join(packages, "terminal", "src"),
      "@pinrail/thread": path.join(packages, "thread", "src", "index.ts"),
    },
    // the packages' own imports of these resolve to the app's copies
    dedupe: SHARED,
  },
  plugins: [
    react(),
    {
      ...license({
        thirdParty: {
          allow: { test: `(${ALLOWED.join(" OR ")})`, failOnUnlicensed: true, failOnViolation: true },
          output: {
            file: path.resolve(__dirname, "notices", "npm.json"),
            template: (dependencies) =>
              JSON.stringify(
                dependencies.map((d) => ({
                  name: d.name,
                  version: d.version,
                  license: d.license,
                  text: d.licenseText,
                  notice: d.noticeText,
                })),
                null,
                2,
              ),
          },
        },
      }),
      apply: "build",
    },
    {
      // The terminal benchmark's page, which the app's window opens in
      // development (src-tauri/src/bench.rs), under the window's own
      // development policy: Tauri applies it only to its own pages.
      name: "bench-csp",
      apply: "serve",
      configureServer(server) {
        const conf = path.resolve(__dirname, "src-tauri", "tauri.conf.json");
        server.middlewares.use("/bench/terminal/app.html", (_req, res, next) => {
          res.setHeader("Content-Security-Policy", JSON.parse(readFileSync(conf, "utf8")).app.security.devCsp);
          next();
        });
      },
    },
  ],
  clearScreen: false,
  server: { port: 5173, strictPort: true, fs: { allow: [searchForWorkspaceRoot(process.cwd()), host, packages] } },
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    // the app loads its scripts from disk, where splitting the main chunk,
    // about 1.2 MB, made no measurable difference to the window's start
    chunkSizeWarningLimit: 1_500,
  },
});
