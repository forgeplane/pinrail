// Builds the scripts the worker injects into tabs, one by one, with
// vite.script.config.ts; `--watch` rebuilds each on change.

import { spawn } from "node:child_process";

const SCRIPTS = ["picker", "markers", "spotlight", "capture-page", "capture-relay", "source", "recorder", "a11y"];
const watch = process.argv.includes("--watch");
const args = [
  "vite",
  "build",
  "--config",
  "vite.script.config.ts",
  ...(watch ? ["--watch", "--mode", "development"] : []),
];

const run = (script) =>
  new Promise((resolve, reject) => {
    const child = spawn("npx", args, { stdio: "inherit", env: { ...process.env, SCRIPT: script } });
    if (watch) return resolve(child);
    child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`${script} failed`))));
  });

if (watch) {
  const children = await Promise.all(SCRIPTS.map(run));
  const stop = () => children.forEach((c) => c.kill());
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} else {
  for (const script of SCRIPTS) await run(script);
}
