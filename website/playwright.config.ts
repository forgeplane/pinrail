import { defineConfig } from "@playwright/test";

// The built site's static files, served as they are deployed, by
// tests/serve.py: `npm run build` first. (`astro preview` runs one detached
// server per project, which a test cannot start and stop.)
export default defineConfig({
  testDir: "tests",
  timeout: 30_000,
  reporter: [["list"]],
  use: { baseURL: "http://127.0.0.1:4329", headless: true },
  webServer: {
    command: "python3 tests/serve.py 4329",
    url: "http://127.0.0.1:4329/",
    reuseExistingServer: !process.env.CI,
  },
});
