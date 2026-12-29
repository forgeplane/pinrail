// Unit tests for the UI's pure logic: formatting, key handling, how events
// change the pending list. They run in Node, with no DOM. Components are
// tested in a browser: against a fake core with vitest.browser.config.ts
// (ui/src/testing/), and end to end against the real core (e2e/shell).
import path from "node:path";
import { defineConfig } from "vitest/config";
import { SHARED } from "./vite.config";

export default defineConfig({
  // JSX as the app builds it, also in the packages, which have no tsconfig
  esbuild: { jsx: "automatic" },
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
    // and the checks of what the app ships, beside its build scripts
    // and Pinrail's plugins for agents, which run in Node too
    include: [
      "ui/src/**/*.test.ts",
      "../../packages/*/src/**/*.test.ts",
      "scripts/**/*.test.mjs",
      "ui/bench/**/*.test.mjs",
      "../runtime/src/agents/*.test.mjs",
    ],
    // those run in a browser, with vitest.browser.config.ts
    exclude: ["ui/src/**/*.browser.test.ts", "../../packages/*/src/**/*.browser.test.ts"],
    environment: "node",
  },
});
