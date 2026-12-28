// The field that asks for a folder on a server, under the button that starts
// an agent there. It is drawn at the end of the body, as a menu is, so what
// holds the button cannot clip it.

import { useCallback, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { runtime } from "../api/runtime";
import { viewportRect } from "../lib/viewport";
import { FolderField } from "./FolderField";
import type { FolderAsk } from "./useAgentStart";

const WIDTH = 420;
/** The most it takes: the field and a full list. */
const HEIGHT = 330;

/** Where the field goes: under the button, or above it when there is more
 *  room there. */
function placeAt(anchor: HTMLElement): CSSProperties {
  const box = viewportRect(anchor);
  const width = Math.min(WIDTH, window.innerWidth - 16);
  const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
  const below = window.innerHeight - box.bottom - 8;
  if (below < HEIGHT && box.top > below) return { left, width, bottom: window.innerHeight - box.top + 4 };
  return { left, width, top: box.bottom + 4 };
}

export function HostFolderField({ ask, anchor }: { ask: FolderAsk; anchor: HTMLElement }) {
  const [style] = useState(() => placeAt(anchor));
  const { host } = ask;
  const browse = useCallback((path: string) => runtime.hostFolders(host, path), [host]);
  return createPortal(
    <FolderField
      id="host-folders"
      className="is-popup"
      style={style}
      folder=""
      folders={[]}
      browse={browse}
      home={ask.home}
      windows={ask.windows}
      // the home folder's own folders show at once
      start={ask.windows ? "~\\" : "~/"}
      onClose={() => ask.answer(null)}
      onChoose={ask.answer}
    />,
    document.body,
  );
}
