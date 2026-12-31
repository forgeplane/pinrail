// The field that chooses a folder: a list of folders, filtered by the path
// or the repository that is typed. On a server, a typed path also offers the
// folders there that it may continue with. The New session page and the
// start of a work item use it.

import { FolderOpen } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { HostFolders, RecentFolder } from "../api/runtime";

/** The folder a typed path on a server is in, as the server's host lists
 *  it: `~` for the home folder itself, and otherwise up to the last `/`,
 *  or on a Windows server the last `/` or `\`. */
export function folderOfTyped(typed: string, windows = false): string {
  if (typed === "~") return "~";
  const last = windows ? Math.max(typed.lastIndexOf("/"), typed.lastIndexOf("\\")) : typed.lastIndexOf("/");
  return typed.slice(0, last + 1);
}

/** How paths are written on a server: with `/`, or with `\` on Windows,
 *  where `\` alone lists the drives and a drive's root, such as `C:\`,
 *  keeps its backslash. */
function serverPaths(windows: boolean) {
  if (!windows) {
    return {
      absolute: /^(?:\/|~)/,
      home: /^~(?:\/|$)/,
      trimmed: (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path),
      join: (folder: string, name: string) => `${folder.replace(/\/+$/, "")}/${name}`,
    };
  }
  return {
    absolute: /^(?:~(?:[\\/]|$)|[A-Za-z]:[\\/]|[\\/])/,
    home: /^~(?:[\\/]|$)/,
    trimmed: (path: string) => {
      const backslashed = path.replace(/\//g, "\\");
      return /^(?:[A-Za-z]:)?\\$/.test(backslashed) ? backslashed : backslashed.replace(/\\+$/, "");
    },
    join: (folder: string, name: string) => (folder ? `${folder.replace(/\\+$/, "")}\\${name}` : name),
  };
}

/** The field and its list, as a popup that closes with Escape or once the
 *  focus leaves it. For a server, `browse` lists a folder there. */
export function FolderField({
  id,
  folder,
  folders,
  noFolder = false,
  chat = false,
  browse,
  home,
  windows = false,
  start = "",
  className = "",
  style,
  onClose,
  onChoose,
  onDialog,
}: {
  /** the popup's id, which its button names */
  id: string;
  folder: string;
  folders: RecentFolder[];
  /** offers No folder first, which chooses "" */
  noFolder?: boolean;
  /** whether No folder is what is chosen */
  chat?: boolean;
  browse?: (path: string) => Promise<HostFolders>;
  /** the server's home folder, which a leading `~` stands for */
  home?: string;
  /** whether the server runs Windows, whose paths have backslashes */
  windows?: boolean;
  /** what the field starts with */
  start?: string;
  className?: string;
  style?: CSSProperties;
  onClose: () => void;
  onChoose: (folder: string) => void;
  /** asks for a folder in the system's dialog, where there is one */
  onDialog?: () => void;
}) {
  const list = `${id}-list`;
  const field = useRef<HTMLInputElement>(null);
  // what is typed next continues the path the field starts with
  useLayoutEffect(() => {
    const input = field.current;
    input?.setSelectionRange(input.value.length, input.value.length);
  }, []);
  const [typed, setTyped] = useState(start);
  const [active, setActive] = useState(0);
  const [listing, setListing] = useState<{ of: string; found: HostFolders } | null>(null);
  const trimmed = typed.trim();
  const query = trimmed.toLowerCase();
  const listed = folders.filter((f) => [f.folder, f.repo ?? ""].some((name) => name.toLowerCase().includes(query)));
  // a typed path that is no recent folder can be chosen as it is
  // a path from the root: /…, or on Windows C:\… or \\server\…; on a server, also ~/…
  const paths = serverPaths(windows);
  const absolute = browse ? paths.absolute.test(trimmed) : /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(trimmed);
  const withHome = browse && home && paths.home.test(trimmed) ? home + trimmed.slice(1) : trimmed;
  // a typed folder names the same folder with or without its last slash
  const expanded = browse ? paths.trimmed(withHome) : withHome.length > 1 ? withHome.replace(/\/+$/, "") : withHome;
  // the list of a Windows server's drives is no folder to start in
  const asTyped = absolute && !(windows && expanded === "\\") && !folders.some((f) => f.folder === expanded);
  // the server's folders the typed path may continue with
  const under = browse && absolute ? folderOfTyped(trimmed, windows) : null;
  useEffect(() => {
    if (!browse || !under || listing?.of === under) return;
    let current = true;
    const timer = setTimeout(() => {
      browse(under).then(
        (found) => current && setListing({ of: under, found }),
        () => current && setListing(null),
      );
    }, 120);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [browse, under, listing?.of]);
  const leaf = under ? trimmed.slice(under.length).toLowerCase() : "";
  const continued =
    under && listing?.of === under
      ? listing.found.folders
          .filter((name) => name.toLowerCase().startsWith(leaf) && name.toLowerCase() !== leaf)
          .slice(0, 30)
          .map((name) => paths.join(listing.found.path, name))
          .filter((path) => path !== expanded && !listed.some((f) => f.folder === path))
      : [];
  // named by its first letters, so that a filter for a folder does not
  // choose it on Enter
  const offersNone = noFolder && (!query || (query.length > 1 && "no folder".startsWith(query)));
  const choices = [
    ...(offersNone ? [""] : []),
    ...(asTyped ? [expanded] : []),
    ...continued,
    ...listed.filter((f) => f.exists).map((f) => f.folder),
  ];

  return (
    <div
      className={`new-session-folders ${className}`.trim()}
      id={id}
      style={style}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onClose();
      }}
    >
      <input
        ref={field}
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls={list}
        aria-label="Folder"
        autoComplete="off"
        spellCheck={false}
        placeholder={
          browse ? `Filter, or type a path such as ${windows ? "~\\code" : "~/code"}` : "Filter, or type a path"
        }
        value={typed}
        onChange={(e) => {
          setTyped(e.target.value);
          setActive(0);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onClose();
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const step = e.key === "ArrowDown" ? 1 : -1;
            setActive((i) => Math.max(0, Math.min(choices.length - 1, i + step)));
          } else if (e.key === "Enter" && choices[active] !== undefined) {
            e.preventDefault();
            onChoose(choices[active]);
          }
        }}
      />
      <ul id={list} role="listbox" aria-label="Recent folders">
        {offersNone ? (
          <li
            role="option"
            aria-selected={chat}
            className={`is-none ${active === 0 ? "is-active" : ""}`.trim()}
            onMouseDown={(e) => {
              e.preventDefault();
              onChoose("");
            }}
          >
            <span>No folder</span>
            <span className="dim">Start a chat, for a question or a throwaway task</span>
          </li>
        ) : null}
        {asTyped ? (
          <li
            role="option"
            aria-selected={active === 0}
            className={active === 0 ? "is-active" : undefined}
            onMouseDown={(e) => {
              e.preventDefault();
              onChoose(expanded);
            }}
          >
            <span className="truncate">{expanded}</span>
            <span className="dim">Use this folder</span>
          </li>
        ) : null}
        {continued.map((path) => {
          const at = choices.indexOf(path);
          return (
            <li
              key={`in:${path}`}
              role="option"
              aria-selected={false}
              className={at === active ? "is-active" : undefined}
              onMouseDown={(e) => {
                e.preventDefault();
                onChoose(path);
              }}
            >
              <span className="truncate">{path}</span>
            </li>
          );
        })}
        {listed.map((f) => {
          const at = choices.indexOf(f.folder);
          return (
            <li
              key={f.folder}
              role="option"
              aria-selected={!chat && f.folder === folder}
              aria-disabled={!f.exists}
              className={[f.exists ? "" : "is-gone", at === active ? "is-active" : ""].join(" ").trim() || undefined}
              onMouseDown={(e) => {
                e.preventDefault();
                if (f.exists) onChoose(f.folder);
              }}
            >
              <span className="truncate">{f.folder}</span>
              <span className="dim">
                {f.exists ? [f.repo, f.branch].filter(Boolean).join(" · ") : "This folder no longer exists."}
              </span>
            </li>
          );
        })}
      </ul>
      {onDialog ? (
        <button
          type="button"
          className="new-session-choose"
          // WebKit does not focus a clicked button, so the list would
          // close on its blur before the click reached the button
          onMouseDown={(e) => e.preventDefault()}
          onClick={onDialog}
        >
          <FolderOpen size={14} aria-hidden="true" /> Choose a folder…
        </button>
      ) : null}
    </div>
  );
}
