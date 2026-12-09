// The tests that need a real browser: the terminal renderers' contract,
// which draws on a canvas, measures fonts and runs WebAssembly, and what
// reads the page's layout, such as find in page. They run in the engine of
// the app's window: WebKit on macOS and Linux, Chromium on Windows, where
// the window is WebView2; PINRAIL_TEST_BROWSER names another.
import path from "node:path";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";
import { SHARED } from "./vite.config";

function browser(): "webkit" | "chromium" | "firefox" {
  const named = process.env.PINRAIL_TEST_BROWSER;
  if (named === "webkit" || named === "chromium" || named === "firefox") return named;
  return process.platform === "win32" ? "chromium" : "webkit";
}

export default defineConfig({
  // what the app serves, such as libghostty-vt's WebAssembly, which
  // scripts/ghostty-wasm.sh builds there
  publicDir: "ui/public",
  // bundled before the tests start: found while a test runs, Vite bundles
  // them then and reloads the page, which leaves two copies of React
  optimizeDeps: {
    include: ["react", "react/jsx-dev-runtime", "react-dom", "react-dom/client", "react-router", "lucide-react"],
  },
  // JSX as the app's tsconfig.json compiles it, also in the packages,
  // which have no tsconfig.json of their own
  esbuild: { jsx: "automatic" },
  // the packages the app shares with the browser extension, and their tests
  server: { fs: { allow: [__dirname, path.resolve(__dirname, "..", "..", "packages")] } },
  resolve: {
    alias: {
      "pinrail-sdk/host": path.resolve(__dirname, "..", "..", "sdk", "host", "host.js"),
      "@pinrail/agent-icons": path.resolve(__dirname, "..", "..", "packages", "agent-icons", "src", "index.tsx"),
      "@pinrail/client": path.resolve(__dirname, "..", "..", "packages", "client", "src", "index.ts"),
      "@pinrail/markdown": path.resolve(__dirname, "..", "..", "packages", "markdown", "src", "index.ts"),
      "@pinrail/terminal": path.resolve(__dirname, "..", "..", "packages", "terminal", "src"),
      "@pinrail/thread": path.resolve(__dirname, "..", "..", "packages", "thread", "src", "index.ts"),
    },
    dedupe: SHARED,
  },
  test: {
    include: [
      "ui/src/**/*.browser.test.ts",
      "ui/src/**/*.browser.test.tsx",
      "../../packages/*/src/**/*.browser.test.ts",
      "../../packages/*/src/**/*.browser.test.tsx",
    ],
    // one file at a time: the files share the page's main thread, so one
    // file's work would delay another's frames and fail its timing checks
    fileParallelism: false,
    browser: {
      enabled: true,
      provider: playwright(),
      headless: true,
      instances: [{ browser: browser() }],
    },
  },
});
