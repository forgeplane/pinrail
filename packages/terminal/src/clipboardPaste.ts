// ⌘V in a terminal, as herdr pastes: the paths of files copied in Finder,
// quoted for the shell, as if they were dropped on it; otherwise the
// clipboard's text; and an image alone as Ctrl+V, so that the agent reads
// the image from the clipboard itself, as it does when the person presses
// Ctrl+V. On a page whose host cannot read the clipboard's files, as
// outside the app, a paste of text alone is left to the renderer.
// Files dropped on a terminal paste their paths the same way.

import { registeredHost } from "./host";
import { quotePath } from "./lib/shell";
import type { TerminalView } from "./view";

/** The paths of the files copied to the clipboard, which only a page whose
 *  host reads files can know: none elsewhere. */
export async function copiedFiles(): Promise<string[]> {
  return (
    (await registeredHost()
      ?.files?.copied()
      .catch(() => [])) ?? []
  );
}

/** The paths of the files of the last drag, `dropped`, which only a page
 *  whose host reads files can know: none elsewhere. */
export async function draggedFiles(dropped?: FileList): Promise<string[]> {
  return (
    (await registeredHost()
      ?.files?.dragged(dropped)
      .catch(() => [])) ?? []
  );
}

/** Whether the page's host reads the files of pastes and drops. */
const readsFiles = () => registeredHost()?.files !== undefined;

/** The paths of a paste's `file:` URLs, as Linux file managers copy files. */
function uriListPaths(data: DataTransfer): string[] {
  return (
    data
      .getData("text/uri-list")
      .split(/\r?\n/)
      .filter((line) => line.startsWith("file://"))
      .map((line) => decodeURIComponent(new URL(line).pathname))
      // file:///C:/… is the drive C:, not a folder of the root
      .map((path) => path.replace(/^\/([A-Za-z]:\/)/, "$1"))
  );
}

/** Takes a paste from the renderer and pastes it into `view`: always on a
 *  page whose host reads the files copied to the clipboard, as the app's
 *  window, and elsewhere only when it carries files or an image. */
export function pasteInto(
  view: Pick<TerminalView, "paste" | "pressKey">,
  event: ClipboardEvent,
  { files = copiedFiles, native = readsFiles() }: { files?: () => Promise<string[]>; native?: boolean } = {},
) {
  const data = event.clipboardData;
  if (!data) return;
  const image = [...data.items].some((item) => item.kind === "file" && item.type.startsWith("image/"));
  if (!native && !data.types.includes("Files") && !image) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  // what the event carries is read before it ends
  const text = data.getData("text/plain");
  const listed = uriListPaths(data);
  void (native ? files() : Promise.resolve([])).then((paths) => {
    const copied = paths.length ? paths : listed;
    if (copied.length) view.paste(copied.map((p) => quotePath(p)).join(" "));
    else if (text) view.paste(text);
    else if (image) view.pressKey({ key: "v", code: "KeyV", ctrlKey: true });
  });
}

/** Lets files be dropped on the terminal. */
export function allowFileDrop(event: DragEvent) {
  if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
}

/** Pastes the paths of the files dropped on `view`, quoted for the shell,
 *  as one paste, and gives it the focus. A drop of anything but files is
 *  left alone. */
export function dropInto(
  view: Pick<TerminalView, "paste" | "focus">,
  event: DragEvent,
  {
    files = draggedFiles,
    native = readsFiles(),
  }: { files?: (dropped?: FileList) => Promise<string[]>; native?: boolean } = {},
) {
  const data = event.dataTransfer;
  if (!data?.types.includes("Files")) return;
  event.preventDefault();
  event.stopPropagation();
  // what the event carries is read before it ends
  const listed = uriListPaths(data);
  const dropped = data.files;
  void (native ? files(dropped) : Promise.resolve([])).then((paths) => {
    const dropped = paths.length ? paths : listed;
    if (!dropped.length) return;
    view.paste(dropped.map((p) => quotePath(p)).join(" "));
    view.focus();
  });
}
