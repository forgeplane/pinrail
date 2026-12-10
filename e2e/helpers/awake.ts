import { spawn } from "node:child_process";

/**
 * Keeps a Mac from sleeping while the tests run: an idle sleep stops the
 * browser, the core and the test runner together, and drops the browser's
 * link to the core. The assertion ends when the test runner does.
 */
export function stayAwake() {
  if (process.platform !== "darwin") return;
  spawn("caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore", detached: true }).unref();
}
