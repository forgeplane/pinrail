// `npm run dev`: builds the extension into dist/ for development and
// rebuilds it on every change. Load dist/ once as an unpacked extension;
// it then reloads itself after each rebuild.

import { spawn } from "node:child_process";

const watch = (args) =>
  spawn("npx", ["vite", "build", "--watch", "--mode", "development", ...args], { stdio: "inherit" });

const builds = [watch([]), watch(["--config", "vite.picker.config.ts"]), watch(["--config", "vite.markers.config.ts"])];
const stop = () => builds.forEach((b) => b.kill());
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
