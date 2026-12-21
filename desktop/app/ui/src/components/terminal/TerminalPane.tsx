// A hosted terminal in the app's window: the app's settings, its tickets
// and attach address, and its links, around HostedTerminal.

import type { ComponentProps } from "react";
import { HostedTerminal, RENDERERS, setTerminalHost } from "@pinrail/terminal";
import { inTauri } from "../../api/client";
import { runtime } from "../../api/runtime";
import { copyText } from "../../lib/clipboard";
import { openAgentLink, revealFile } from "../../lib/native";
import { useSettings } from "../../state/settings";

export { terminalPool } from "@pinrail/terminal";

/** The paths of the files copied to the clipboard, which the shell reads
 *  and a browser cannot. */
async function copiedFiles() {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string[]>("clipboard_files");
}

/** WebView2's channel to the app, which only the window on Windows has. */
interface WebView2 {
  postMessageWithAdditionalObjects?: (message: string, objects: FileList) => void;
}

/** The message a drop's files are posted to the app with, as
 *  src-tauri/src/clipboard_windows.rs reads it. */
const DROP = "pinrail:dropped-files";
let drops = 0;

/** The paths of the files of the last drag, `dropped`. On Windows the page
 *  hands the app the dropped files, whose paths it reads; on macOS it
 *  reads the drag's own pasteboard. */
async function draggedFiles(dropped?: FileList) {
  const webview = (globalThis as { chrome?: { webview?: WebView2 } }).chrome?.webview;
  // each drop has a number of its own, which its paths come back with
  const id = ++drops;
  if (webview?.postMessageWithAdditionalObjects) {
    if (!dropped?.length) return [];
    webview.postMessageWithAdditionalObjects(`${DROP}:${id}`, dropped);
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<string[]>("dragged_files", { id });
}

setTerminalHost({
  renderers: RENDERERS,
  ticket: runtime.ticket,
  attachUrl: runtime.attachUrl,
  openLink: (uri, terminal) => openTerminalLink(uri, terminal),
  files: inTauri() ? { copied: copiedFiles, dragged: draggedFiles } : undefined,
  copyText,
});

const SUMMARY = [{ keys: ["Ctrl", "`"], label: "Summary" }];

type HostedProps = Omit<ComponentProps<typeof HostedTerminal>, "settings">;

/** A hosted terminal, of a session unless it has `hints` of its own; with
 *  `autoFocus`, it takes the keyboard once it is shown. The terminal takes
 *  its size unless another viewer controls it. */
export function TerminalPane({ hints = SUMMARY, ...props }: HostedProps) {
  const { settings } = useSettings();
  const { renderer, option_as_meta, screen_reader, clipboard_write } = settings.runtime.terminal;
  return (
    <HostedTerminal
      takeFreeControl
      {...props}
      hints={hints}
      settings={{
        renderer,
        optionAsMeta: option_as_meta,
        screenReader: screen_reader,
        clipboardWrite: clipboard_write,
      }}
    />
  );
}

/** Opens a link from the terminal: a web or mail link in the system's
 *  browser or mail client, as the agent's own links, which may lead to a
 *  server on this machine; a file shown in its folder rather than opened,
 *  since a program's output can name any file, an app among them. A file
 *  in the terminal of a server, whose id is `<host>:<id>`, is on that
 *  server, so it is not shown. */
export function openTerminalLink(uri: string, terminal: string) {
  if (/^file:/i.test(uri)) {
    if (terminal.includes(":")) return;
    let path: string;
    try {
      path = decodeURIComponent(new URL(uri).pathname);
    } catch {
      return;
    }
    revealFile(path);
  } else openAgentLink(uri);
}
