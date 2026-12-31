// The workspaces in Settings › Projects: a tab for each, which shows its
// projects and repositories, the workspace's own row at the top of its tab,
// and the dialog that deletes one. A repository or a project dropped on a
// tab moves to that workspace, and a tab dropped on another takes its place.

import { MoreHorizontal, Pencil, Plus, Star, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import type { Workspace } from "../../api/types";
import { plural } from "../../lib/format";
import { Dialog } from "../Dialog";
import { ProjectAvatar } from "../ProjectAvatar";
import { Select } from "../Select";
import { Tooltip } from "../Tooltip";
import { Toggle } from "./controls";

/** The types of what is dragged in the section: a repository's name, a
 *  project's id and a workspace's id. */
export const DRAGGED_REPO = "application/x-pinrail-repo";
export const DRAGGED_PROJECT = "application/x-pinrail-project";
const DRAGGED_WORKSPACE = "application/x-pinrail-workspace";

/** A workspace as its avatar takes it. */
export const avatarOf = (workspace: Workspace) => ({ ...workspace, image: null });

/** `ids` with `moved` put where `onto` is. */
export function reordered(ids: string[], moved: string, onto: string): string[] {
  const rest = ids.filter((id) => id !== moved);
  rest.splice(ids.indexOf(onto), 0, moved);
  return rest;
}

/** What a workspace has, such as "2 projects · 5 repos". */
const contents = ({ projects, repos }: Workspace) =>
  [projects ? plural(projects, "project", "projects") : null, plural(repos, "repo", "repos")]
    .filter(Boolean)
    .join(" · ");

/** A tab for each workspace, with its avatar, its name and, under it, how many
 *  projects and repositories it has, and a button that starts a new one. */
export function WorkspaceTabs({
  workspaces,
  current,
  onSelect,
  onNew,
  onMoveRepo,
  onMoveProject,
  onOrder,
}: {
  workspaces: Workspace[];
  current: string;
  onSelect: (id: string) => void;
  onNew: () => void;
  onMoveRepo: (repo: string, workspace: string) => void;
  onMoveProject: (project: string, workspace: string) => void;
  onOrder: (ids: string[]) => void;
}) {
  // the tab under what is dragged
  const [dropOn, setDropOn] = useState<string | null>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const carried = (event: DragEvent) =>
    [DRAGGED_REPO, DRAGGED_PROJECT, DRAGGED_WORKSPACE].find((type) => event.dataTransfer.types.includes(type));

  const onDrop = (event: DragEvent, onto: string) => {
    const type = carried(event);
    if (!type) return;
    event.preventDefault();
    setDropOn(null);
    const value = event.dataTransfer.getData(type);
    if (!value) return;
    if (type === DRAGGED_REPO) onMoveRepo(value, onto);
    else if (type === DRAGGED_PROJECT) onMoveProject(value, onto);
    else if (value !== onto)
      onOrder(
        reordered(
          workspaces.map((w) => w.id),
          value,
          onto,
        ),
      );
  };

  // the arrow keys move between the tabs, as in any tab list
  const step = (event: React.KeyboardEvent, index: number) => {
    const next =
      event.key === "ArrowRight"
        ? (index + 1) % workspaces.length
        : event.key === "ArrowLeft"
          ? (index - 1 + workspaces.length) % workspaces.length
          : null;
    if (next === null) return;
    event.preventDefault();
    onSelect(workspaces[next].id);
    tabs.current[next]?.focus();
  };

  return (
    <div className="workspace-tabs" data-setting="Workspaces">
      <div role="tablist" aria-label="Workspaces" className="workspace-tablist">
        {workspaces.map((workspace, index) => (
          <button
            key={workspace.id}
            ref={(el) => void (tabs.current[index] = el)}
            type="button"
            role="tab"
            id={`workspace-tab-${workspace.id}`}
            aria-selected={workspace.id === current}
            tabIndex={workspace.id === current ? 0 : -1}
            className={`workspace-tab ${dropOn === workspace.id ? "is-drop" : ""}`}
            draggable
            onClick={() => onSelect(workspace.id)}
            onKeyDown={(event) => step(event, index)}
            onDragStart={(event) => {
              event.dataTransfer.setData(DRAGGED_WORKSPACE, workspace.id);
              event.dataTransfer.effectAllowed = "move";
            }}
            onDragEnd={() => setDropOn(null)}
            onDragOver={(event) => {
              if (!carried(event)) return;
              event.preventDefault();
              event.dataTransfer.dropEffect = "move";
              setDropOn(workspace.id);
            }}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropOn(null);
            }}
            onDrop={(event) => onDrop(event, workspace.id)}
          >
            <ProjectAvatar project={avatarOf(workspace)} size={24} />
            <span className="workspace-tab-text">
              <span className="workspace-tab-name truncate">{workspace.name}</span>
              <span className="workspace-tab-count">{contents(workspace)}</span>
            </span>
          </button>
        ))}
      </div>
      <button type="button" className="bar-button workspace-new" onClick={onNew}>
        <Plus size={14} /> New workspace
      </button>
    </div>
  );
}

/** The selected workspace's row at the top of its tab: its avatar and
 *  name, whether it is the default, whether it notifies while another is
 *  selected, and its menu. */
export function WorkspaceRow({
  workspace,
  alone,
  onNotify,
  onMenu,
}: {
  workspace: Workspace;
  /** the only workspace, which no other can be selected instead of */
  alone: boolean;
  onNotify: (notify: boolean) => void;
  onMenu: (anchor: HTMLElement) => void;
}) {
  return (
    <div
      data-setting={`workspace:${workspace.id}`}
      className="workspace-row"
      role="group"
      aria-label={`${workspace.name} workspace`}
    >
      <ProjectAvatar project={avatarOf(workspace)} size={24} />
      <h3 className="truncate">{workspace.name}</h3>
      {workspace.default ? (
        <Tooltip label="New repositories go to this workspace">
          <span className="workspace-default">Default</span>
        </Tooltip>
      ) : null}
      <span className="workspace-row-gap" />
      {alone ? null : (
        <label data-setting={`workspace-notify:${workspace.id}`} className="workspace-notify">
          <span>Notify when another workspace is selected</span>
          <Toggle
            checked={workspace.notify === "all"}
            onChange={onNotify}
            label={`Notify about ${workspace.name} when another workspace is selected`}
          />
        </label>
      )}
      <button
        type="button"
        className="bar-button"
        aria-label={`${workspace.name} workspace actions`}
        aria-haspopup="menu"
        onClick={(event) => onMenu(event.currentTarget)}
      >
        <MoreHorizontal size={15} />
      </button>
    </div>
  );
}

/** The entries of a workspace's menu. */
export const workspaceMenu = (
  workspace: Workspace,
  last: boolean,
  actions: { edit: () => void; makeDefault: () => void; remove: () => void },
) => [
  { label: "Edit…", icon: Pencil, onPick: actions.edit },
  ...(workspace.default ? [] : [{ label: "Make default", icon: Star, onPick: actions.makeDefault }]),
  { kind: "separator" as const },
  {
    label: "Delete workspace…",
    icon: Trash2,
    danger: true,
    onPick: actions.remove,
    disabled: last ? "The last workspace cannot be deleted" : undefined,
  },
];

/** Asks which workspace takes the projects and repositories of the one
 *  being deleted. Nothing else is deleted. */
export function DeleteWorkspaceDialog({
  workspace,
  others,
  onDelete,
  onClose,
}: {
  workspace: Workspace;
  others: Workspace[];
  onDelete: (moveTo: string) => void;
  onClose: () => void;
}) {
  const [moveTo, setMoveTo] = useState(others.find((w) => w.default)?.id ?? others[0]?.id ?? "");
  const fieldId = useId();
  useEffect(() => {
    document.getElementById(fieldId)?.focus();
  }, [fieldId]);
  const held = [
    workspace.projects ? `${workspace.projects} ${workspace.projects === 1 ? "project" : "projects"}` : null,
    workspace.repos ? `${workspace.repos} ${workspace.repos === 1 ? "repository" : "repositories"}` : null,
  ].filter(Boolean);
  return (
    <Dialog labelledBy="workspace-delete-title" className="project-dialog" onClose={onClose}>
      <div className="dialog-head">
        <h2 id="workspace-delete-title">Delete {workspace.name}?</h2>
      </div>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (moveTo) onDelete(moveTo);
        }}
      >
        <p className="dim">
          {held.length ? `Its ${held.join(" and ")} move to another workspace. ` : null}
          Their reviews, work items and sessions stay as they are.
        </p>
        <div className="feedback-field">
          <label htmlFor={fieldId}>Move them to</label>
          <Select
            id={fieldId}
            label="Move them to"
            value={moveTo}
            onChange={setMoveTo}
            options={others.map((w) => ({
              value: w.id,
              label: w.name,
              icon: <ProjectAvatar project={avatarOf(w)} size={16} />,
            }))}
          />
        </div>
        <div className="dialog-actions">
          <button type="button" className="chrome-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="chrome-button button-danger" disabled={!moveTo}>
            Delete workspace
          </button>
        </div>
      </form>
    </Dialog>
  );
}
