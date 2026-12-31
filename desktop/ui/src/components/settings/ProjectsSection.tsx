// The Projects section of Settings: named sets of repositories that the
// inbox, work items and sessions can show one at a time, and that the
// sidebar can group by. A heading per project, its repositories as rows
// with their work items' key prefix, and the repositories in no project
// last. A repository moves by dragging it under another heading, or from
// its menu. Projects are made and changed in a form in the section; only
// deleting asks in a dialog over Settings. A tab for each workspace shows
// its projects and repositories.

import type { SettingMatch } from "./SettingsSearch";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderGit2,
  FolderSync,
  GripVertical,
  KeyRound,
  LayoutGrid,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, errorMessage } from "../../api/client";
import type { Project, ProjectRepo, Workspace } from "../../api/types";
import { PopoverMenu, type MenuEntry } from "../PopoverMenu";
import { Tooltip } from "../Tooltip";
import { SearchInput } from "../SearchInput";
import { PROJECT_COLORS, ProjectAvatar, colorOf, type ProjectColor } from "../ProjectAvatar";
import { plural } from "../../lib/format";
import { iconInput, leastUsedColor } from "../../lib/projectAvatar";
import { squarePng } from "../../lib/projectImage";
import { countFeature } from "../../lib/usage";
import { useLive } from "../../state/live";
import { takeWorkspaceTab, useWorkspace } from "../../state/workspace";
import { useToast } from "../../state/toasts";
import { Dialog } from "../Dialog";
import { MergeRepoDialog } from "../MergeRepoDialog";
import { useLoad } from "../../lib/useLoad";
import { useDragDrop } from "../../lib/useDragDrop";
import { useWindowKey } from "../../lib/useWindowKey";
import { SettingsPage } from "./layout";
import {
  DRAGGED_PROJECT,
  DRAGGED_REPO,
  DeleteWorkspaceDialog,
  WorkspaceRow,
  WorkspaceTabs,
  avatarOf,
  workspaceMenu,
} from "./Workspaces";

/** The key of the repositories in no project, among the groups. */
const LOOSE = "-";

type Menu = { anchor: HTMLElement; label: string; entries: MenuEntry[] };
/** The form open in the section: a new project, or one being changed. */
type Form =
  | { kind: "new"; repos: string[] }
  | { kind: "edit"; project: Project }
  | { kind: "new-workspace" }
  | { kind: "edit-workspace"; workspace: Workspace };
type Confirm =
  | { kind: "delete"; project: Project }
  | { kind: "delete-repo"; repo: ProjectRepo }
  | { kind: "merge-repo"; repo: ProjectRepo }
  | { kind: "delete-workspace"; workspace: Workspace };

export function ProjectsSection({
  startNew,
  onStarted,
  onLeave,
  focus,
}: {
  startNew: boolean;
  onStarted: () => void;
  /** closes Settings */
  onLeave: () => void;
  focus?: SettingMatch | null;
}) {
  const live = useLive();
  const toast = useToast();
  const [menu, setMenu] = useState<Menu | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  // the repository whose key prefix is being changed, in its row
  const [prefixing, setPrefixing] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // Escape closes an open form, wherever the focus is, and Settings stays
  // open. The dialog's listener on the window may run before this one or
  // after it, as it does when Settings opens on this section.
  useWindowKey(
    (event) => {
      if (event.key !== "Escape" || (!form && !prefixing) || confirm || document.querySelector(".menu-popup")) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setForm(null);
      setPrefixing(null);
    },
    { capture: true },
  );
  const drag = useDragDrop(DRAGGED_REPO);
  const dropOn = drag.dropOn;
  const [folded, setFolded] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  // the workspace whose tab is open: the selected one, or the first with All workspaces
  const { selected, select } = useWorkspace();
  const [tab, setTab] = useState<string | null>(() => takeWorkspaceTab() ?? selected?.id ?? null);
  const [requestedTab, setRequestedTab] = useState<SettingMatch | null>();
  if (requestedTab !== focus) {
    setRequestedTab(focus);
    if (focus?.workspace) setTab(focus.workspace);
  }
  // bumped after a change made here, so the section shows it without
  // waiting for the event that announces it
  const [reloads, setReloads] = useState(0);
  const listing = useLoad(() => api.projects(), [live.projectsVersion, reloads]).data;

  useEffect(() => countFeature("page_projects"), []);
  // the New project command opens the form here, once
  useEffect(() => {
    if (!startNew) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a request that opening the section carries, taken once
    setForm({ kind: "new", repos: [] });
    onStarted();
  }, [startNew, onStarted]);
  // a menu opened on a project or a repository that changed since is stale
  const [menuVersion, setMenuVersion] = useState(live.projectsVersion);
  if (menuVersion !== live.projectsVersion) {
    setMenuVersion(live.projectsVersion);
    setMenu(null);
  }

  const workspaces = listing?.workspaces ?? [];
  const current = workspaces.find((w) => w.id === tab) ?? workspaces[0];
  const inCurrent = (row: { workspace_id: string }) => !current || row.workspace_id === current.id;
  // by name, as the core lists them, in the open tab's workspace
  const projects = (listing?.projects ?? []).filter(inCurrent);
  const loose = (listing?.loose ?? []).filter(inCurrent);
  const words = filter.trim().toLowerCase();
  const matches = (text: string) => !words || text.toLowerCase().includes(words);
  const named = (repo: ProjectRepo) => [repo.repo, ...(repo.merged ?? [])].some(matches);
  // a project shown whole when its name matches, otherwise with the
  // repositories that do
  const shown = projects
    .map((p) => (matches(p.name) ? p : { ...p, repos: p.repos.filter(named) }))
    .filter((p) => !words || matches(p.name) || p.repos.length);
  const shownLoose = loose.filter(named);

  const move = useCallback(
    async (repo: string, project: string | null) => {
      try {
        await api.moveRepo(repo, project);
      } catch (error) {
        toast(errorMessage(error), "danger");
      }
      // shown at once, whether or not the event stream brings the change
      setReloads((n) => n + 1);
    },
    [toast],
  );

  /** Runs a change to the workspaces, reports a failure, and shows the result. */
  const change = useCallback(
    async (run: () => Promise<unknown>) => {
      try {
        await run();
      } catch (error) {
        toast(errorMessage(error), "danger");
      }
      setReloads((n) => n + 1);
    },
    [toast],
  );
  const otherWorkspaces = workspaces.filter((w) => w.id !== current?.id);
  /** A menu's entries that move something to another workspace. */
  const moveToWorkspace = (onPick: (workspace: string) => void): MenuEntry[] =>
    otherWorkspaces.length
      ? [
          { kind: "separator" },
          { kind: "heading", label: "Move to workspace" },
          ...otherWorkspaces.map<MenuEntry>((w) => ({
            label: w.name,
            mark: <ProjectAvatar project={avatarOf(w)} size={14} />,
            onPick: () => onPick(w.id),
          })),
        ]
      : [];

  const projectOf = (repo: string) => projects.find((p) => p.repos.some((r) => r.repo === repo)) ?? null;

  const repoMenu = (row: ProjectRepo, anchor: HTMLElement) => {
    const repo = row.repo;
    const current = projectOf(repo);
    const targets = projects.filter((p) => p.id !== current?.id);
    setMenu({
      anchor,
      label: repo,
      entries: [
        { kind: "heading", label: `Move ${repo} to` },
        ...targets.map<MenuEntry>((p) => ({ label: p.name, icon: LayoutGrid, onPick: () => move(repo, p.id) })),
        ...(targets.length ? [{ kind: "separator" } as MenuEntry] : []),
        { label: "New project…", icon: Plus, onPick: () => setForm({ kind: "new", repos: [repo] }) },
        ...(current
          ? [{ label: `Remove from ${current.name}`, icon: X, onPick: () => move(repo, null) } as MenuEntry]
          : []),
        ...moveToWorkspace((workspace) => void change(() => api.setRepoWorkspace(repo, workspace))),
        { kind: "separator" },
        { label: "Change key prefix…", icon: KeyRound, onPick: () => setPrefixing(repo) },
        {
          label: "Merge into repository…",
          icon: FolderSync,
          onPick: () => setConfirm({ kind: "merge-repo", repo: row }),
        },
        ...(row.merged ?? []).map<MenuEntry>((name) => ({
          label: `Stop using the name ${name}`,
          icon: Unlink,
          onPick: () =>
            void change(async () => {
              await api.releaseRepoName(name);
              toast(`New work under ${name} goes to a repository of its own again. What was merged stays in ${repo}.`);
            }),
        })),
        {
          label: "Delete repository…",
          icon: Trash2,
          danger: true,
          onPick: () => setConfirm({ kind: "delete-repo", repo: row }),
        },
      ],
    });
  };

  const projectMenu = (project: Project, anchor: HTMLElement) =>
    setMenu({
      anchor,
      label: project.name,
      entries: [
        { label: "Edit…", icon: Pencil, onPick: () => setForm({ kind: "edit", project }) },
        ...moveToWorkspace((workspace) => void change(() => api.setProjectWorkspace(project.id, workspace))),
        { kind: "separator" },
        {
          label: "Delete project…",
          icon: Trash2,
          danger: true,
          onPick: () => setConfirm({ kind: "delete", project }),
        },
      ],
    });

  // a repository dropped on a project's group goes in that project, and
  // dropped on the last group, in none
  const dropTarget = (key: string, project: string | null) =>
    drag.target(key, (repo) => {
      if (projectOf(repo)?.id !== (project ?? undefined)) void move(repo, project);
    });

  const toggle = (key: string) =>
    setFolded((now) => (now.includes(key) ? now.filter((k) => k !== key) : [...now, key]));
  // every group in the section, the repositories in no project included
  const groupKeys = [...shown.map((p) => p.id), ...(shownLoose.length ? [LOOSE] : [])];
  const allFolded = groupKeys.length > 0 && groupKeys.every((key) => folded.includes(key));

  /** How many sessions or work items a repository has, as a link to the page
   *  that lists them. A repository in another workspace than the selected
   *  one selects its own, or the page would list nothing. */
  const count = (repo: ProjectRepo, pathname: string, text: string) => {
    const page = { pathname, search: `?repo=${encodeURIComponent(repo.repo)}` };
    return (
      <Link
        className="project-count"
        to={page}
        // a drag that starts here moves the repository, not the link
        draggable={false}
        onClick={(event) => {
          if (selected && selected.id !== repo.workspace_id) {
            event.preventDefault();
            select(repo.workspace_id, page);
          }
          onLeave();
        }}
      >
        {text}
      </Link>
    );
  };

  const repoRow = (repo: ProjectRepo) =>
    prefixing === repo.repo ? (
      <li key={repo.repo} className="project-repo is-editing" data-testid="project-repo">
        <GripVertical size={13} className="project-grip" aria-hidden />
        <FolderGit2 size={14} className="project-repo-icon" aria-hidden />
        <PrefixEditor
          repo={repo}
          onSave={async (prefix) => {
            await api.setPrefix(repo.repo, prefix);
            setReloads((n) => n + 1);
            toast(`${repo.repo}'s work items are keyed ${prefix} now`);
            setPrefixing(null);
          }}
          onClose={() => setPrefixing(null)}
        />
      </li>
    ) : (
      <li key={repo.repo} className="project-repo" data-testid="project-repo" {...drag.source(repo.repo)}>
        <GripVertical size={13} className="project-grip" aria-hidden />
        <FolderGit2 size={14} className="project-repo-icon" aria-hidden />
        <span className="project-repo-main">
          <span className="project-repo-name truncate" title={repo.repo}>
            {repo.repo}
          </span>
          <span className="project-counts">
            {repo.sessions ? count(repo, "/sessions", plural(repo.sessions, "session", "sessions")) : null}
            {repo.open_items ? count(repo, "/items", plural(repo.open_items, "open item", "open items")) : null}
          </span>
          {repo.merged?.length ? (
            <span className="project-repo-merged">Also known as {repo.merged.join(", ")}</span>
          ) : null}
        </span>
        {repo.prefix ? (
          <Tooltip label="The prefix of its work items' keys">
            <span className="project-prefix">{repo.prefix}</span>
          </Tooltip>
        ) : null}
        <button
          type="button"
          className="bar-button project-row-menu"
          aria-label={`${repo.repo} actions`}
          aria-haspopup="menu"
          onClick={(event) => repoMenu(repo, event.currentTarget)}
        >
          <MoreHorizontal size={14} />
        </button>
      </li>
    );

  // a project's heading carries the project to another workspace's tab
  const projectDrag = (id: string) =>
    workspaces.length > 1
      ? {
          draggable: true,
          onDragStart: (event: React.DragEvent) => {
            event.dataTransfer.setData(DRAGGED_PROJECT, id);
            event.dataTransfer.effectAllowed = "move";
          },
        }
      : {};

  const head = (key: string, title: string, icon: typeof LayoutGrid, count: number, actions?: Project) => {
    const open = !folded.includes(key);
    const Icon = icon;
    return (
      <div className="project-group-head" {...(actions ? projectDrag(actions.id) : {})}>
        <button
          type="button"
          className="project-fold"
          aria-expanded={open}
          aria-label={open ? `Fold ${title}` : `Unfold ${title}`}
          onClick={() => toggle(key)}
        >
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        {actions ? (
          <ProjectAvatar project={actions} size={20} />
        ) : (
          <Icon size={14} className="project-group-icon" aria-hidden />
        )}
        <h3>{title}</h3>
        {actions?.description ? (
          <span className="project-group-description truncate" title={actions.description}>
            {actions.description}
          </span>
        ) : null}
        <span className="project-group-meta">{plural(count, "repository", "repositories")}</span>
        {actions ? (
          <span className="project-group-actions">
            <button
              type="button"
              className="bar-button"
              aria-label={`${actions.name} actions`}
              aria-haspopup="menu"
              onClick={(event) => projectMenu(actions, event.currentTarget)}
            >
              <MoreHorizontal size={15} />
            </button>
          </span>
        ) : null}
      </div>
    );
  };

  return (
    <SettingsPage title="Projects">
      <p className="settings-intro">
        Group your repositories into projects. The inbox, work items and sessions can show one project at a time, and
        the sidebar can group by project. Drag a repository under a project to move it.
      </p>
      {current ? (
        <>
          <WorkspaceTabs
            workspaces={workspaces}
            current={current.id}
            onSelect={(id) => {
              setTab(id);
              setForm(null);
            }}
            onNew={() => setForm({ kind: "new-workspace" })}
            onMoveRepo={(repo, workspace) => void change(() => api.setRepoWorkspace(repo, workspace))}
            onMoveProject={(project, workspace) => void change(() => api.setProjectWorkspace(project, workspace))}
            onOrder={(ids) => void change(() => api.orderWorkspaces(ids))}
          />
          {form?.kind === "edit-workspace" ? null : (
            <WorkspaceRow
              workspace={current}
              alone={workspaces.length === 1}
              onNotify={(on) => void change(() => api.updateWorkspace(current.id, { notify: on ? "all" : "none" }))}
              onMenu={(anchor) =>
                setMenu({
                  anchor,
                  label: current.name,
                  entries: workspaceMenu(current, workspaces.length === 1, {
                    edit: () => setForm({ kind: "edit-workspace", workspace: current }),
                    makeDefault: () => void change(() => api.updateWorkspace(current.id, { default: true })),
                    remove: () => setConfirm({ kind: "delete-workspace", workspace: current }),
                  }),
                })
              }
            />
          )}
        </>
      ) : null}
      {form?.kind === "new-workspace" || form?.kind === "edit-workspace" ? (
        <ProjectForm
          kind="workspace"
          title={form.kind === "new-workspace" ? "New workspace" : `Edit ${form.workspace.name}`}
          action={form.kind === "new-workspace" ? "Create workspace" : "Save"}
          project={form.kind === "edit-workspace" ? { ...avatarOf(form.workspace), description: null } : undefined}
          suggested={leastUsedColor(workspaces)}
          onSave={async ({ name, color, emoji }) => {
            if (form.kind === "new-workspace") {
              const made = await api.createWorkspace(name, { color, emoji });
              setTab(made.id);
            } else await api.updateWorkspace(form.workspace.id, { name, color, emoji });
            setForm(null);
            setReloads((n) => n + 1);
          }}
          onClose={() => setForm(null)}
        />
      ) : null}
      <div className="projects-bar" data-setting="Projects and repositories">
        <label className="search-field">
          <Search size={14} aria-hidden="true" />
          <SearchInput
            label="Filter projects and repositories"
            placeholder="Filter projects and repositories…"
            value={filter}
            onChange={setFilter}
          />
        </label>
        <Tooltip label={allFolded ? "Expand all" : "Collapse all"} side="bottom">
          <button
            type="button"
            className="chrome-button"
            aria-label={allFolded ? "Expand all" : "Collapse all"}
            disabled={groupKeys.length === 0}
            onClick={() => setFolded(allFolded ? [] : groupKeys)}
          >
            {allFolded ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
          </button>
        </Tooltip>
        <button
          type="button"
          className="chrome-button button-primary"
          disabled={form?.kind === "new"}
          onClick={() => setForm({ kind: "new", repos: [] })}
        >
          <Plus size={14} /> New project
        </button>
      </div>

      {form?.kind === "new" ? (
        <ProjectForm
          key={form.repos.join(",")}
          title="New project"
          action="Create project"
          repos={form.repos}
          suggested={leastUsedColor(projects)}
          onSave={async ({ name, description, color, emoji, image }) => {
            const made = await api.createProject(
              name,
              { description, color, emoji, workspace_id: current?.id },
              form.repos,
            );
            // the project exists now: a failed image is reported, not the creation
            setForm(null);
            setReloads((n) => n + 1);
            if (image)
              await api
                .setProjectImage(made.id, image)
                .catch((error) =>
                  toast(`${made.name} was created, but its image was not saved: ${errorMessage(error)}`, "danger"),
                );
          }}
          onClose={() => setForm(null)}
        />
      ) : null}

      {listing && projects.length === 0 && form?.kind !== "new" ? (
        <section className="projects-intro" role="status">
          <LayoutGrid size={22} className="projects-intro-icon" aria-hidden />
          <div>
            <h3>No projects yet</h3>
            <p className="dim">
              A project puts the work of several repositories together, such as an app, its infrastructure and its
              plugins. Click New project to make one.
            </p>
          </div>
        </section>
      ) : null}

      <div className="project-groups">
        {shown.map((project) =>
          form?.kind === "edit" && form.project.id === project.id ? (
            <ProjectForm
              key={project.id}
              title={`Edit ${project.name}`}
              action="Save"
              project={form.project}
              onSave={async ({ image, ...change }) => {
                await api.updateProject(project.id, change);
                if (image !== undefined) await api.setProjectImage(project.id, image);
                setForm(null);
                setReloads((n) => n + 1);
              }}
              onClose={() => setForm(null)}
            />
          ) : (
            <section
              key={project.id}
              className={`project-group ${dropOn === project.id ? "is-drop" : ""}`}
              aria-label={project.name}
              data-testid="project-group"
              {...dropTarget(project.id, project.id)}
            >
              {head(project.id, project.name, LayoutGrid, project.repos.length, project)}
              {folded.includes(project.id) ? null : (
                <ul className="project-repos" aria-label={`${project.name} repositories`}>
                  {project.repos.map(repoRow)}
                  {project.repos.length === 0 ? <li className="project-empty">Drop a repository here</li> : null}
                </ul>
              )}
            </section>
          ),
        )}

        {shownLoose.length ? (
          <section
            className={`project-group is-loose ${dropOn === LOOSE ? "is-drop" : ""}`}
            aria-label="Repositories in no project"
            {...dropTarget(LOOSE, null)}
          >
            {head(LOOSE, "In no project", FolderGit2, shownLoose.length)}
            {folded.includes(LOOSE) ? null : <ul className="project-repos">{shownLoose.map(repoRow)}</ul>}
          </section>
        ) : null}
      </div>

      {menu ? (
        <PopoverMenu
          anchor={menu.anchor}
          label={menu.label}
          entries={menu.entries}
          align="right"
          onClose={() => setMenu(null)}
        />
      ) : null}
      {confirm?.kind === "delete-repo" ? (
        <DeleteRepoDialog
          repo={confirm.repo}
          onDelete={async () => {
            try {
              const gone = await api.deleteRepo(confirm.repo.repo);
              setReloads((n) => n + 1);
              toast(
                `Deleted ${gone.repo}: ${plural(gone.reviews, "review", "reviews")}, ${plural(gone.sessions, "session", "sessions")} and ${plural(gone.items, "work item", "work items")}`,
              );
            } catch (error) {
              toast(errorMessage(error), "danger");
            }
            setConfirm(null);
          }}
          onClose={() => setConfirm(null)}
        />
      ) : null}
      {confirm?.kind === "merge-repo" ? (
        <MergeRepoDialog
          from={confirm.repo.repo}
          choices={[...(listing?.projects ?? []).flatMap((p) => p.repos), ...(listing?.loose ?? [])]
            .map((r) => r.repo)
            .filter((repo) => repo !== confirm.repo.repo)
            .sort()}
          onClose={() => {
            setConfirm(null);
            setReloads((n) => n + 1);
          }}
        />
      ) : null}
      {confirm?.kind === "delete-workspace" ? (
        <DeleteWorkspaceDialog
          workspace={confirm.workspace}
          others={workspaces.filter((w) => w.id !== confirm.workspace.id)}
          onDelete={(moveTo) => {
            void change(() => api.deleteWorkspace(confirm.workspace.id, moveTo));
            setTab(moveTo);
            setConfirm(null);
          }}
          onClose={() => setConfirm(null)}
        />
      ) : null}
      {confirm?.kind === "delete" ? (
        <DeleteDialog
          project={confirm.project}
          onDelete={async () => {
            try {
              await api.deleteProject(confirm.project.id);
            } catch (error) {
              toast(errorMessage(error), "danger");
            }
            setReloads((n) => n + 1);
            setConfirm(null);
          }}
          onClose={() => setConfirm(null)}
        />
      ) : null}
    </SettingsPage>
  );
}

/** Escape in a form of the section cancels it, and leaves Settings open. */
/** A project's name and, optionally, a line on what it is, its colour, icon
 *  and image: for a new project, or to change one. A new project started
 *  from a repository's menu says it begins with that repository. */
function ProjectForm({
  kind = "project",
  title,
  action,
  project,
  repos,
  suggested,
  onSave,
  onClose,
}: {
  /** a workspace takes a name, a colour and an icon, and no description or image */
  kind?: "project" | "workspace";
  title: string;
  action: string;
  /** the project to change; none for a new one */
  project?: Pick<Project, "id" | "name" | "description" | "color" | "emoji" | "image">;
  /** the repositories a new project begins with */
  repos?: string[];
  /** the colour a new project starts with */
  suggested?: ProjectColor;
  /** `image` is a new PNG, `null` to remove the project's, or left out to keep it */
  onSave: (fields: {
    name: string;
    description: string;
    color: string;
    emoji: string;
    image?: Blob | null;
  }) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  // a new project starts with the colour fewest projects show, which the
  // person can change
  const [color, setColor] = useState<ProjectColor>(() => (project ? colorOf(project) : (suggested ?? "red")));
  const [emoji, setEmoji] = useState(project?.emoji ?? "");
  const nameId = useId();
  const titleId = useId();
  const colourId = useId();
  // a PNG chosen here, with its preview, or "removed" for the project's own
  const [image, setImage] = useState<{ png: Blob; url: string } | "removed" | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  useEffect(() => () => void (image && image !== "removed" && URL.revokeObjectURL(image.url)), [image]);
  const choose = async (file: File | undefined) => {
    if (!file) return;
    try {
      const png = await squarePng(file);
      setImage({ png, url: URL.createObjectURL(png) });
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "The image could not be read.");
    }
  };
  const hasImage = image === "removed" ? false : !!image || !!project?.image;
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.select();
    input.current?.scrollIntoView({ block: "nearest" });
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await onSave({
        name,
        description,
        color,
        emoji,
        image: image === "removed" ? null : image ? image.png : undefined,
      });
    } catch (e) {
      setError(errorMessage(e));
      setSaving(false);
    }
  };

  return (
    <form className="project-form" aria-labelledby={titleId} onSubmit={submit}>
      <h3 id={titleId}>{title}</h3>
      <div className="feedback-field">
        <label htmlFor={nameId}>Name</label>
        {/* the avatar as it will show, beside the name it takes its letter from */}
        <span className="project-name-row">
          {/* a PNG dropped on the preview is chosen as the image */}
          <span
            className="project-avatar-drop"
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("Files")) event.preventDefault();
            }}
            onDrop={(event) => {
              event.preventDefault();
              void choose(event.dataTransfer.files[0]);
            }}
          >
            <ProjectAvatar
              project={{ id: project?.id ?? "", name: name || "?", color, emoji, image: project?.image }}
              size={32}
              src={image === "removed" ? "" : image?.url}
            />
          </span>
          <input
            id={nameId}
            ref={input}
            className="feedback-input"
            value={name}
            maxLength={80}
            placeholder={kind === "workspace" ? "Such as Work" : "Such as Pinrail"}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
          />
        </span>
      </div>
      {kind === "project" ? (
        <label className="feedback-field">
          <span>Description (optional)</span>
          <input
            className="feedback-input"
            value={description}
            maxLength={280}
            placeholder="Such as The app, its plugins and its website"
            onChange={(event) => {
              setDescription(event.target.value);
              setError(null);
            }}
          />
        </label>
      ) : null}
      <div className="project-form-row">
        <div className="feedback-field">
          <span id={colourId}>Colour</span>
          <div className="project-swatches" role="radiogroup" aria-labelledby={colourId}>
            {PROJECT_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={color === c}
                aria-label={c[0].toUpperCase() + c.slice(1)}
                className={`project-swatch ${color === c ? "is-on" : ""}`}
                style={{ background: `var(--project-${c})` }}
                onClick={() => setColor(c)}
              />
            ))}
          </div>
        </div>
        <label className="feedback-field">
          <span>Icon (optional)</span>
          <input
            className="feedback-input"
            value={emoji}
            maxLength={8}
            placeholder="An emoji, or up to three letters"
            onChange={(event) => {
              setEmoji(iconInput(event.target.value));
              setError(null);
            }}
          />
        </label>
      </div>
      {kind === "project" ? (
        <div className="feedback-field">
          <span>Image (optional)</span>
          <span className="project-image-row">
            <button type="button" className="chrome-button" onClick={() => picker.current?.click()}>
              Choose PNG…
            </button>
            {hasImage ? (
              <button type="button" className="chrome-button" onClick={() => setImage("removed")}>
                Remove image
              </button>
            ) : null}
            <input
              ref={picker}
              type="file"
              accept="image/png"
              hidden
              aria-label="Image"
              onChange={(event) => {
                void choose(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </span>
          <span className="project-field-hint">
            A PNG takes the place of the icon, and its middle square is kept. You can also drop one on the avatar.
            Without an icon or an image, the avatar shows the name&apos;s first letter.
          </span>
        </div>
      ) : null}
      {repos?.length ? (
        <p className="dim project-dialog-note">It starts with {repos.join(", ")}. Drag more repositories under it.</p>
      ) : repos ? (
        <p className="dim project-dialog-note">Add repositories by dragging them under it.</p>
      ) : null}
      {error ? <p className="notice notice-danger">{error}</p> : null}
      <div className="dialog-actions">
        <button type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="chrome-button button-primary" disabled={!name.trim() || saving}>
          {action}
        </button>
      </div>
    </form>
  );
}

/** Changes the prefix of a repository's work item keys, in its row. Its old
 *  keys still find its items, so links and commit messages that name them
 *  keep working. */
function PrefixEditor({
  repo,
  onSave,
  onClose,
}: {
  repo: ProjectRepo;
  onSave: (prefix: string) => Promise<void>;
  onClose: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [prefix, setPrefix] = useState(repo.prefix ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hintId = useId();
  const valid = /^[A-Z]{2,5}$/.test(prefix);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  return (
    <form
      className="prefix-edit"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!valid || busy) return;
        setBusy(true);
        setError(null);
        try {
          await onSave(prefix);
        } catch (e) {
          setError(errorMessage(e));
          setBusy(false);
        }
      }}
    >
      <span className="prefix-edit-line">
        <span className="project-repo-name truncate">{repo.repo}</span>
        <input
          ref={field}
          className="settings-input prefix-edit-input"
          aria-label={`Key prefix of ${repo.repo}`}
          aria-describedby={hintId}
          value={prefix}
          maxLength={5}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="characters"
          spellCheck={false}
          onChange={(e) => setPrefix(e.target.value.toUpperCase().replace(/[^A-Z]/g, ""))}
        />
        <button
          type="submit"
          className="chrome-button button-primary"
          disabled={!valid || busy || prefix === repo.prefix}
        >
          Save
        </button>
        <button type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
      </span>
      <span id={hintId} className="project-field-hint">
        Two to five capital letters. New work items are numbered {valid ? prefix : "ABC"}-1, {valid ? prefix : "ABC"}-2
        and so on, and the old keys still find the existing ones.
      </span>
      {error ? <span className="notice notice-danger">{error}</span> : null}
    </form>
  );
}

function DeleteRepoDialog({
  repo,
  onDelete,
  onClose,
}: {
  repo: ProjectRepo;
  onDelete: () => void;
  onClose: () => void;
}) {
  const confirm = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState("");
  const confirmId = useId();
  const confirmed = typed.trim() === repo.repo;
  useEffect(() => {
    confirm.current?.focus();
  }, [onClose]);
  return (
    <Dialog labelledBy="repo-delete-title" className="project-dialog" onClose={onClose}>
      <div className="dialog-head">
        <h2 id="repo-delete-title">Delete {repo.repo}?</h2>
      </div>
      <p className="dim">
        All of its work items, reviews, questions and sessions will be deleted from Pinrail, including the history. This
        cannot be undone.
      </p>
      {repo.waiting ? (
        <p className="dim" data-testid="repo-delete-waiting">
          {plural(repo.waiting, "review or question", "reviews or questions")} still{" "}
          {repo.waiting === 1 ? "waits" : "wait"}. They will be discarded first, and the agents waiting on them will be
          told to stop.
        </p>
      ) : null}
      <form
        className="repo-delete-confirm"
        onSubmit={(event) => {
          event.preventDefault();
          if (confirmed) onDelete();
        }}
      >
        <label htmlFor={confirmId}>
          To confirm, type <strong>{repo.repo}</strong>
        </label>
        <input
          ref={confirm}
          id={confirmId}
          className="settings-input"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
        />
        <div className="dialog-actions">
          <button type="button" className="chrome-button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="chrome-button button-danger" disabled={!confirmed}>
            Delete repository
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function DeleteDialog({ project, onDelete, onClose }: { project: Project; onDelete: () => void; onClose: () => void }) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    cancel.current?.focus();
  }, [onClose]);
  return (
    <Dialog labelledBy="project-delete-title" className="project-dialog" onClose={onClose}>
      <div className="dialog-head">
        <h2 id="project-delete-title">Delete {project.name}?</h2>
      </div>
      <p className="dim">
        Its repositories will be in no project. Their reviews, questions and sessions stay as they are.
      </p>
      <div className="dialog-actions">
        <button ref={cancel} type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="chrome-button button-danger" onClick={onDelete}>
          Delete project
        </button>
      </div>
    </Dialog>
  );
}
