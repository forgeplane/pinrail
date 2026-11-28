// A Vite plugin that copies libghostty-vt's WebAssembly, which
// scripts/ghostty-wasm.sh builds for the app, into the extension, where the
// terminal loads it from /ghostty/ghostty-vt.wasm. Without it, the terminal
// falls back to xterm.

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

const BUILT = fileURLToPath(new URL("../desktop/app/ui/public/ghostty/ghostty-vt.wasm", import.meta.url));

export function ghosttyWasm(outDir: string): Plugin {
  return {
    name: "pinrail-ghostty-wasm",
    apply: "build",
    closeBundle() {
      if (!existsSync(BUILT)) {
        this.warn("libghostty-vt's WebAssembly is not built: run scripts/ghostty-wasm.sh; the terminal uses xterm");
        return;
      }
      mkdirSync(join(outDir, "ghostty"), { recursive: true });
      copyFileSync(BUILT, join(outDir, "ghostty", "ghostty-vt.wasm"));
    },
  };
}
