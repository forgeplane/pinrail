// The folder the page shown is about, which a new terminal starts in: the
// session's on its page, and on a review's the one of the session that
// sent it. The page shown last wins, as in pageRepo.ts.

import { useEffect } from "react";

/** A folder, on this computer or on the server `host`. */
export type PageFolder = { folder: string; host?: string | null; repo?: string | null };
/** The folder itself, or the session that has it. */
export type PageFolderSource = PageFolder | { session: { agent: string; id: string } };

const named: { source: PageFolderSource }[] = [];

/** Names the folder the calling page is about, while it shows it. */
export function usePageFolder(source: PageFolderSource | null) {
  // a source with the same contents is the same one
  const key = source && JSON.stringify(source);
  useEffect(() => {
    if (!key) return;
    const entry = { source: JSON.parse(key) as PageFolderSource };
    named.push(entry);
    return () => {
      const at = named.indexOf(entry);
      if (at >= 0) named.splice(at, 1);
    };
  }, [key]);
}

/** The folder the pages shown now name, the last one first. */
export const pageFolder = () => named.at(-1)?.source ?? null;
