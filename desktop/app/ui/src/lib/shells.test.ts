import { describe, expect, test } from "vitest";
import type { Shell } from "../api/runtime";
import { activeAfter, shellFolder, shellLabel, shellProgram } from "./shells";

const shell = (terminal: string, change: Partial<Shell> = {}): Shell => ({
  terminal,
  host: "local",
  folder: "/work/acme-api",
  repo: null,
  started_at: "2026-12-19T10:00:00Z",
  program: null,
  busy: false,
  ...change,
});

describe("a tab", () => {
  test("has the folder's name", () => {
    expect(shellFolder(shell("a"))).toBe("acme-api");
    expect(shellFolder(shell("a", { folder: "C:\\work\\api\\" }))).toBe("api");
    expect(shellFolder(shell("a", { folder: "/" }))).toBe("/");
  });

  test("has the folder the terminal is in while it waits, and the program while one runs", () => {
    const zsh = (cwd?: string) => ({ name: "zsh", args: ["-zsh"], cwd });
    expect(shellLabel(shell("a", { program: zsh("/work/web") }))).toBe("web");
    expect(shellLabel(shell("a", { program: zsh("/Users/maya") }))).toBe("~");
    // a host that cannot say: the folder it started in
    expect(shellLabel(shell("a", { program: zsh() }))).toBe("acme-api");
    expect(shellLabel(shell("a"))).toBe("acme-api");
    const dev = { name: "npm", args: ["npm", "run", "dev"], cwd: "/work/web" };
    expect(shellLabel(shell("a", { program: dev, busy: true }))).toBe("npm run dev");
    expect(shellLabel(shell("a", { busy: true }))).toBe("acme-api");
  });

  test("names the shell while it waits, and the command while one runs", () => {
    expect(shellProgram(shell("a"))).toBe("");
    expect(shellProgram(shell("a", { program: { name: "zsh", args: ["-zsh"] } }))).toBe("zsh");
    const running = { name: "node", args: ["/usr/local/bin/npm", "run", "dev"] };
    expect(shellProgram(shell("a", { program: running, busy: true }))).toBe("npm run dev");
    expect(shellProgram(shell("a", { program: { name: "vim", args: [] }, busy: true }))).toBe("vim");
  });
});

test("a tab that closes gives its place to the next one, or to the one before it", () => {
  const [a, b, c] = ["a", "b", "c"].map((t) => shell(t));
  expect(activeAfter("b", [a, b, c], [a, c])).toBe("c");
  expect(activeAfter("c", [a, b, c], [a, b])).toBe("b");
  expect(activeAfter("a", [a, b, c], [a, c])).toBe("a");
  // the first list read, after the active terminal ended
  expect(activeAfter("gone", [], [a, b])).toBe("b");
  // none are listed while the host connects: the choice stays
  expect(activeAfter("b", [a, b], [])).toBe("b");
});
