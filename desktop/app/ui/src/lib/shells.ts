// The person's own terminals, as the terminal panel shows them: what a tab
// says, which folder a new one starts in, and which tab takes the place of
// one that closed.

import { api } from "../api/client";
import { runtime, type Shell } from "../api/runtime";
import { short } from "../components/welcome/names";
import { pageFolder, type PageFolder } from "./pageFolder";
import { pageRepo } from "./pageRepo";

/** The last part of a path, of this computer or of a Windows one. */
const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** The folder the terminal is in now, or the one it started in when its
 *  host cannot say. */
export const currentFolder = (shell: Shell) => shell.program?.cwd || shell.folder;

/** That folder's name, with ~ for the home folder. */
export function shellFolder(shell: Shell): string {
  const folder = currentFolder(shell);
  return short(folder) === "~" ? "~" : lastPart(folder);
}

/** What a tab shows: the program while one runs, and otherwise the folder
 *  the terminal is in. */
export const shellLabel = (shell: Shell) => (shell.busy && shellProgram(shell)) || shellFolder(shell);

/** What runs in the terminal: the command, or the shell's name while it
 *  waits for one. A login shell's name starts with a dash. */
export function shellProgram({ program, busy }: Shell): string {
  if (!program) return "";
  const [command, ...args] = program.args ?? [];
  const name = (text: string) => lastPart(text).replace(/^-/, "");
  if (!busy || !command) return name(program.name ?? command ?? "");
  return [name(command), ...args].join(" ");
}

/** The terminal to show once those listed as `before` became `after`:
 *  `active` while it is there, else the one that took its place. */
export function activeAfter(active: string | null, before: Shell[], after: Shell[]): string | null {
  if (!after.length || after.some((s) => s.terminal === active)) return active;
  const at = before.findIndex((s) => s.terminal === active);
  if (at < 0) return after[after.length - 1].terminal;
  return after[Math.min(at, after.length - 1)].terminal;
}

/** Where a terminal opens: a folder, or the home folder without one, on
 *  this computer or on the server `host`. */
export type TerminalPlace = { folder?: string; host?: string | null; repo?: string | null };

/** Opens a terminal in the window's panel, which listens for this. */
export const openTerminal = (place: TerminalPlace) =>
  window.dispatchEvent(new CustomEvent<TerminalPlace>("pinrail:open-terminal", { detail: place }));

/** Shows an open terminal in the window's panel, which listens for this. */
export const showTerminal = (shell: Shell) =>
  window.dispatchEvent(new CustomEvent<Shell>("pinrail:show-terminal", { detail: shell }));

/** A folder a new terminal can start in, and what it is the folder `of`. */
export type FolderToOpen = PageFolder & { of: string };

/** The folders a new terminal can start in, the first that exists first:
 *  the one the page shown is about, the last one used in the page's
 *  repository, and the one the active terminal is in. After them
 *  comes the home folder, which needs no name. */
export async function foldersToOpen(active: Shell | null): Promise<FolderToOpen[]> {
  const folders: FolderToOpen[] = [];
  // a folder that cannot be read is passed over for the next
  const source = pageFolder();
  if (source && "folder" in source) folders.push({ ...source, of: "this session" });
  else if (source) {
    const { agent, id } = source.session;
    // the session comes with any part: the messages are a short one
    const session = await api.sessionParts(agent, id, { parts: ["messages"] }).then(
      (thread) => thread.session,
      () => null,
    );
    if (session?.folder)
      folders.push({ folder: session.folder, host: session.host, repo: session.repo, of: "this session" });
  }
  const repo = pageRepo();
  if (repo) {
    const recent = await runtime.recentFolders().catch(() => []);
    // the list has the most recently used first
    const used = recent.find((f) => f.repo === repo && f.exists);
    if (used) folders.push({ folder: used.folder, repo, of: "this repository" });
  }
  if (active) {
    const host = active.host === "local" ? null : active.host;
    folders.push({ folder: currentFolder(active), host, repo: active.repo, of: "this terminal" });
  }
  return folders;
}
