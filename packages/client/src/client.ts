// The typed client for Pinrail's /api/v1, shared by the app's window and the
// browser extension. A page gives the server's address and its token with
// setServerSource before its first request: the app gives the person token,
// and the extension its browser token. Without a source, the client uses
// the default port and no token.

import type {
  Attached,
  SentPick,
  BrowserExtension,
  SharedTab,
  CatalogEntry,
  Info,
  Inspection,
  ItemComment,
  ItemDetail,
  Notice,
  Plugin,
  Project,
  ProjectsListing,
  Workspace,
  RepoMerge,
  Review,
  ReviewEvent,
  ReviewListing,
  ReviewView,
  ServerSettings,
  TelemetryStatus,
  Session,
  SessionComment,
  SessionItemEvent,
  NamedSession,
  SessionMessage,
  SessionStatus,
  SessionTurn,
  Stage,
  Element,
  ThemeEntry,
  Violation,
  WorkItem,
  FoundItem,
  InboxCounts,
  ItemStatus,
  Notification,
  NotificationList,
  NotificationTab,
} from "./types";

export class ApiError extends Error {
  status: number;
  kind: string;
  violations: Violation[];
  constructor(status: number, body: unknown) {
    const said = (body ?? {}) as { message?: string; error?: string; violations?: unknown };
    super(said.message ?? `request failed (${status})`);
    this.status = status;
    this.kind = said.error ?? "error";
    this.violations = Array.isArray(said.violations) ? said.violations : [];
  }
}

// every status an item can have, as a record so that a status added to
// ItemStatus has to be added here too
const itemStatuses: Record<ItemStatus, true> = {
  open: true,
  in_progress: true,
  on_hold: true,
  done: true,
  cancelled: true,
};
/** The `status` that lists items whatever their status. */
export const EVERY_ITEM_STATUS = Object.keys(itemStatuses).join(",");

/** What went wrong, for the person: the core's own words, the first
 *  violation's when it refused a field, or `fallback` when the core could
 *  not be reached or the error is not the core's. */
export function errorMessage(error: unknown, fallback = "Pinrail could not be reached."): string {
  if (!(error instanceof ApiError)) return fallback;
  return error.violations[0]?.message ?? error.message;
}

export type Server = { url: string; token: string };
let server: Promise<Server> | undefined;
let source: (() => Promise<Server>) | undefined;

/** Takes the server and the token from `read` from now on. A page calls it
 *  before its first request, and again when the server or the token
 *  changes. */
export function setServerSource(read: () => Promise<Server>) {
  source = read;
  server = undefined;
}

function serverInfo(): Promise<Server> {
  server ??= source ? source() : Promise.resolve({ url: "http://127.0.0.1:4747", token: "" });
  // a failed answer is asked for again next time, not kept
  const asked = server;
  asked.catch(() => {
    if (server === asked) server = undefined;
  });
  return server;
}

export async function serverUrl(): Promise<string> {
  return (await serverInfo()).url;
}

/** The headers of a write: the core takes a write from the app's window
 *  only with the person token, and from a browser extension only with its
 *  browser token. Reads go without it. */
async function writeHeaders(contentType?: string): Promise<Record<string, string>> {
  const headers: Record<string, string> = { authorization: `Bearer ${(await serverInfo()).token}` };
  if (contentType) headers["content-type"] = contentType;
  return headers;
}

/** A call to the core's API, as JSON. A write carries the person token,
 *  and so does a read with `asPerson`, of what only the person reads. */
export async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  { asPerson = false }: { asPerson?: boolean } = {},
): Promise<T> {
  const response = await fetch(`${await serverUrl()}${path}`, {
    method,
    // the core refuses a write that does not say it is JSON, even an empty one
    headers: method === "GET" ? (asPerson ? await writeHeaders() : {}) : await writeHeaders("application/json"),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined as T;
  if (!response.ok) throw new ApiError(response.status, await errorBody(response));
  const text = await response.text();
  return (text ? JSON.parse(text) : null) as T;
}

/** What a failed response says, when it is the server's JSON; a proxy's
 *  page or a cut-off body says nothing, and the status speaks for it. */
async function errorBody(response: Response): Promise<unknown> {
  try {
    return JSON.parse(await response.text());
  } catch {
    return null;
  }
}

/** An id or a name as one path segment. */
const seg = encodeURIComponent;

export type InstallRequest = { source: string; link?: boolean } | { id: string };

/** The lists of a session's thread to read, and what narrows them. */
export type ThreadParts = {
  parts: ("statuses" | "messages" | "turns" | "comments" | "item_events" | "items")[];
  from_turn?: number;
  item?: string[];
  review?: string[];
};

const query = (params: Record<string, string | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v) q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
};

/** A list of notifications: its tab, its filters, each with its
 *  alternatives, and its page. */
export type NotificationQuery = {
  tab?: NotificationTab;
  kind?: string[];
  scope?: string[];
  plugin?: string[];
  q?: string;
  done?: boolean;
  /** only the reviews with a starred round */
  starred?: boolean;
  /** the workspace's notifications, and those that name no repository */
  workspace?: string;
  limit?: number;
  offset?: number;
};

/** The filters as the core takes them: each list joined with commas. */
const notificationFilters = (f: NotificationQuery): Record<string, string | undefined> => ({
  tab: f.tab,
  kind: f.kind?.length ? f.kind.join(",") : undefined,
  scope: f.scope?.length ? f.scope.join(",") : undefined,
  plugin: f.plugin?.length ? f.plugin.join(",") : undefined,
  q: f.q || undefined,
  done: f.done ? "true" : undefined,
  starred: f.starred ? "true" : undefined,
  workspace: f.workspace || undefined,
});

export const api = {
  info: () => request<Info>("GET", "/api/v1/info"),
  listReviews: (params: Record<string, string | undefined> = {}) =>
    request<ReviewListing>("GET", `/api/v1/reviews${query(params)}`),
  /** a plugin's sample, sent as a new review: what `pinrail submit <plugin> --sample` does */
  sendSample: (plugin: string, body: { title?: string; sample?: string } = {}) =>
    request<Review>("POST", `/api/v1/plugins/${seg(plugin)}/sample`, body),
  /** lets a copied plugin's skill reach the connected agents, or stops it */
  allowSkill: (plugin: string, allowed: boolean) =>
    request<Plugin>("PATCH", `/api/v1/plugins/${seg(plugin)}/skill`, { allowed }),
  getReview: (id: string) => request<Review>("GET", `/api/v1/reviews/${seg(id)}`),
  /** the sessions, those waiting for the person first */
  sessions: (params: Record<string, string | undefined> = {}) =>
    request<{ sessions: Session[]; total: number; facets: { repos: string[]; unassigned: boolean } }>(
      "GET",
      `/api/v1/sessions${query(params)}`,
    ),
  /** how many work items are open, in progress or on hold, and how many of them are in progress */
  itemCounts: (workspace?: string) =>
    request<{ open: number; in_progress: number }>(
      "GET",
      `/api/v1/items/counts${workspace ? `?workspace=${encodeURIComponent(workspace)}` : ""}`,
    ),
  /** the work items the filters keep, without their descriptions: by
   *  default those open or in progress */
  items: (
    params: {
      status?: string;
      repo?: string;
      project?: string;
      q?: string;
      agent?: string;
      session?: string;
      queued?: "true";
      /** `title`: `q` is looked for in the titles only */
      in?: "title";
      workspace?: string;
    } = {},
  ) => request<{ items: WorkItem[]; next: string[] }>("GET", `/api/v1/items${query({ ...params, fields: "summary" })}`),
  /** the items whose title, description or comments match `q`, best first */
  searchItems: (params: {
    q: string;
    status?: string;
    repo?: string;
    project?: string;
    limit?: number;
    workspace?: string;
  }) =>
    request<{ items: FoundItem[] }>(
      "GET",
      `/api/v1/items/search${query({ ...params, limit: params.limit?.toString() })}`,
    ),
  /** puts an item in the person's queue, or moves it: at the end, or
   *  before or after a queued item; answers the queue in order */
  queueItem: (key: string, place: { before?: string; after?: string } = {}) =>
    request<{ items: WorkItem[] }>("PUT", `/api/v1/items/${seg(key)}/queue`, place),
  /** takes an item out of the person's queue; answers the queue in order */
  unqueueItem: (key: string) => request<{ items: WorkItem[] }>("DELETE", `/api/v1/items/${seg(key)}/queue`),
  /** adds a work item, as the person */
  addItem: (item: {
    repo: string;
    title: string;
    body?: string;
    /** the files the body shows, by the names it links them under */
    attachments?: Record<string, Attached>;
    parent?: string;
  }) => request<WorkItem>("POST", "/api/v1/items", item),
  /** puts every round of a review under exactly these work items, by their keys */
  setReviewItems: (id: string, items: string[]) => request<void>("PUT", `/api/v1/reviews/${seg(id)}/items`, { items }),
  /** sets a repository's work item key prefix */
  setPrefix: (repo: string, prefix: string) => request<void>("PATCH", `/api/v1/repos/${seg(repo)}`, { prefix }),
  /** a work item with everything about it */
  item: (key: string) => request<ItemDetail>("GET", `/api/v1/items/${seg(key)}`),
  /** deletes a work item and its sub-items, as the person */
  deleteItem: (key: string) => request<{ deleted: number }>("DELETE", `/api/v1/items/${seg(key)}`),
  /** comments on a work item, as the person */
  commentItem: (key: string, body: string, attachments?: Record<string, unknown>) =>
    request<ItemComment>("POST", `/api/v1/items/${seg(key)}/comments`, {
      body,
      ...(attachments && Object.keys(attachments).length ? { attachments } : {}),
    }),
  /** changes the text of the person's own comment */
  editComment: (key: string, id: string, body: string) =>
    request<ItemComment>("PATCH", `/api/v1/items/${seg(key)}/comments/${seg(id)}`, { body }),
  deleteComment: (key: string, id: string) => request<void>("DELETE", `/api/v1/items/${seg(key)}/comments/${seg(id)}`),
  /** changes a work item, whole or not at all, as the person */
  editItem: (key: string, change: Record<string, unknown>) =>
    request<{ item: ItemDetail; now_ready: { key: string; title: string }[] }>(
      "PATCH",
      `/api/v1/items/${seg(key)}`,
      change,
    ),
  /** the projects by name, and the repositories in none */
  projects: () => request<ProjectsListing>("GET", "/api/v1/projects"),
  /** creates a project, in the default workspace unless `workspace_id` names
   *  one, moving into it any of the repositories that are in another */
  createProject: (
    name: string,
    details: { description?: string; color?: string; emoji?: string; workspace_id?: string } = {},
    repos: string[] = [],
  ) => request<Project>("POST", "/api/v1/projects", { name, ...details, repos }),
  /** creates a workspace after the others */
  createWorkspace: (name: string, details: { color?: string; emoji?: string } = {}) =>
    request<Workspace>("POST", "/api/v1/workspaces", { name, ...details }),
  /** changes what is given of a workspace; an empty colour or emoji removes it */
  updateWorkspace: (
    id: string,
    change: { name?: string; color?: string; emoji?: string; notify?: "all" | "none"; default?: true },
  ) => request<Workspace>("PATCH", `/api/v1/workspaces/${seg(id)}`, change),
  /** puts the workspaces in this order, which names each of them once */
  orderWorkspaces: (ids: string[]) => request<void>("PUT", "/api/v1/workspaces/order", { ids }),
  /** deletes a workspace, moving its projects and repositories to `moveTo` */
  deleteWorkspace: (id: string, moveTo: string) =>
    request<void>("DELETE", `/api/v1/workspaces/${seg(id)}?move_to=${encodeURIComponent(moveTo)}`),
  /** moves a project, with its repositories, to a workspace */
  setProjectWorkspace: (project: string, workspace: string) =>
    request<void>("PUT", `/api/v1/projects/${seg(project)}/workspace`, { workspace_id: workspace }),
  /** moves a repository to a workspace, out of its project if that is in another */
  setRepoWorkspace: (repo: string, workspace: string) =>
    request<void>("PUT", `/api/v1/repos/${seg(repo)}/workspace`, { workspace_id: workspace }),
  /** changes what is given of a project; an empty description, colour or emoji removes it */
  updateProject: (id: string, change: { name?: string; description?: string; color?: string; emoji?: string }) =>
    request<Project>("PATCH", `/api/v1/projects/${seg(id)}`, change),
  /** stores a file's bytes under their SHA-256, for a description or a
   *  comment to carry; the core keeps one copy of the same bytes */
  uploadFile: async (file: File): Promise<{ sha256: string; size: number; media_type: string }> => {
    const bytes = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const sha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const response = await fetch(`${await serverUrl()}/api/v1/attachments/${sha256}`, {
      method: "PUT",
      headers: await writeHeaders("application/octet-stream"),
      body: bytes,
    });
    if (!response.ok) throw new ApiError(response.status, await errorBody(response));
    return { sha256, size: bytes.byteLength, media_type: file.type || "application/octet-stream" };
  },
  /** saves a file the person attaches to a session's prompt, in a folder
   *  the agent can read; answers its path and the name it was saved under */
  saveSessionFile: async (agent: string, id: string, file: File): Promise<{ path: string; name: string }> => {
    const name = encodeURIComponent(file.name || "file");
    const response = await fetch(`${await serverUrl()}/api/v1/sessions/${seg(agent)}/${seg(id)}/files/${name}`, {
      method: "PUT",
      headers: await writeHeaders("application/octet-stream"),
      body: file,
    });
    if (!response.ok) throw new ApiError(response.status, await errorBody(response));
    return (await response.json()) as { path: string; name: string };
  },
  /** saves a file the person attaches in the new session box, before the
   *  session exists, among the files of `draft`; the start names it by
   *  the name it was saved under */
  stageFile: async (draft: string, file: File): Promise<{ path: string; name: string }> => {
    const name = encodeURIComponent(file.name || "file");
    const response = await fetch(`${await serverUrl()}/api/v1/staged-files/${seg(draft)}/${name}`, {
      method: "PUT",
      headers: await writeHeaders("application/octet-stream"),
      body: file,
    });
    if (!response.ok) throw new ApiError(response.status, await errorBody(response));
    return (await response.json()) as { path: string; name: string };
  },
  /** sets the PNG a project's avatar shows, or removes it with null */
  setProjectImage: async (id: string, png: Blob | null) => {
    const response = await fetch(`${await serverUrl()}/api/v1/projects/${seg(id)}/image`, {
      method: png ? "PUT" : "DELETE",
      headers: await writeHeaders(png ? "image/png" : undefined),
      body: png ?? undefined,
    });
    if (!response.ok) throw new ApiError(response.status, await errorBody(response));
    return (await response.json()) as Project;
  },
  /** deletes a project; its repositories are in none after it */
  deleteProject: (id: string) => request<void>("DELETE", `/api/v1/projects/${seg(id)}`),
  deleteRepo: (repo: string) =>
    request<{ repo: string; reviews: number; sessions: number; items: number; discarded: number }>(
      "DELETE",
      `/api/v1/repos/${seg(repo)}`,
    ),
  /** puts a repository in a project, out of the one it was in, or in none with null */
  moveRepo: (repo: string, project: string | null) =>
    request<void>("PUT", `/api/v1/repos/${seg(repo)}/project`, { project_id: project }),
  /** what merging a repository into another one moves */
  mergePreview: (repo: string, into: string) =>
    request<RepoMerge>("GET", `/api/v1/repos/${seg(repo)}/merge?into=${encodeURIComponent(into)}`),
  /** moves everything in a repository to another one */
  mergeRepo: (repo: string, into: string) => request<RepoMerge>("POST", `/api/v1/repos/${seg(repo)}/merge`, { into }),
  /** gives a merged repository's name back to it: what was merged stays */
  releaseRepoName: (repo: string) => request<void>("DELETE", `/api/v1/repos/${seg(repo)}/merge`),
  /** stops offering to move what is left in a renamed repository */
  keepRepo: (repo: string) => request<void>("POST", `/api/v1/repos/${seg(repo)}/keep`),
  /** archives a session, or brings it back */
  archiveSession: (agent: string, id: string, archived: boolean) =>
    request<void>(archived ? "PUT" : "DELETE", `/api/v1/sessions/${seg(agent)}/${seg(id)}/archive`),
  /** pins a session to the top of the session lists, or unpins it */
  pinSession: (agent: string, id: string, pinned: boolean) =>
    request<void>(pinned ? "PUT" : "DELETE", `/api/v1/sessions/${seg(agent)}/${seg(id)}/pin`),
  /** moves a chat to the repository of a folder */
  moveChat: (agent: string, id: string, folder: string) =>
    request<void>("PUT", `/api/v1/sessions/${seg(agent)}/${seg(id)}/repository`, { folder }),
  /** renames a session, or with null gives it back the name Pinrail gave it */
  renameSession: (agent: string, id: string, name: string | null) =>
    request<void>("PATCH", `/api/v1/sessions/${seg(agent)}/${seg(id)}`, { name }),
  /** deletes a session: stops its run, withdraws what waits, gives up its items */
  deleteSession: (agent: string, id: string) => request<void>("DELETE", `/api/v1/sessions/${seg(agent)}/${seg(id)}`),
  /** Marks a session seen, which clears Finished, or unread, which brings it back. */
  setSeen: (agent: string, id: string, seen: boolean) =>
    request<void>(seen ? "PUT" : "DELETE", `/api/v1/sessions/${seg(agent)}/${seg(id)}/seen`),
  /** the chemical elements sessions are named after, by atomic number */
  elements: () => request<{ elements: Element[] }>("GET", "/api/v1/elements"),
  /** the stages agents started, newest first, those whose names hold every word of q */
  stages: (params: { q?: string; limit?: string }) =>
    request<{ stages: Stage[] }>("GET", `/api/v1/stages${query(params)}`),
  /** a session and its questions and reviews, oldest first, its statuses, the comments its agent wrote on
   *  work items, and the person's messages */
  session: (agent: string, id: string) =>
    request<{
      session: Session;
      items: Review[];
      statuses: SessionStatus[];
      messages: SessionMessage[];
      comments?: SessionComment[];
      item_events?: SessionItemEvent[];
      turns?: SessionTurn[];
    }>("GET", `/api/v1/sessions/${seg(agent)}/${seg(id)}`),
  /** a session with some of its thread's lists: those `parts` names, the turns from `from_turn` on, the
   *  comments and item events of the items `item` names, and the reviews `review` names */
  sessionParts: (agent: string, id: string, ask: ThreadParts) => {
    const q = new URLSearchParams({ parts: ask.parts.join(",") });
    if (ask.from_turn !== undefined) q.set("from_turn", String(ask.from_turn));
    if (ask.item) q.set("item", ask.item.join(","));
    if (ask.review) q.set("review", ask.review.join(","));
    return request<{
      session: Session;
      items?: Review[];
      statuses?: SessionStatus[];
      messages?: SessionMessage[];
      comments?: SessionComment[];
      item_events?: SessionItemEvent[];
      turns?: SessionTurn[];
    }>("GET", `/api/v1/sessions/${seg(agent)}/${seg(id)}?${q}`);
  },
  /** sends the agent a message: typed into its terminal when Pinrail runs
   *  it, or with its next status; a `local_id` makes a resend the same
   *  message, `browserTab` names the tab beside the side panel, and `under` sends a
   *  copy to each running session under it, which `copies` lists */
  sendMessage: (
    agent: string,
    id: string,
    text: string,
    localId?: string,
    options?: { browserTab?: number; under?: boolean },
  ) =>
    request<SessionMessage & { copies?: (NamedSession & { error?: string })[] }>(
      "POST",
      `/api/v1/sessions/${seg(agent)}/${seg(id)}/messages`,
      {
        text,
        local_id: localId,
        ...(options?.browserTab !== undefined ? { browser_tab: options.browserTab } : {}),
        ...(options?.under ? { under: true } : {}),
      },
    ),
  /** the sessions under this one that Pinrail runs: those its agent
   *  started, those they started, and so on */
  runningUnder: async (agent: string, id: string) =>
    (await request<{ sessions: NamedSession[] }>("GET", `/api/v1/sessions/${seg(agent)}/${seg(id)}/under`)).sessions,
  /** records a batch of elements picked in the browser extension, for the
   *  agent to read with `pinrail browser picks` */
  recordPicks: (agent: string, id: string, picks: object[]) =>
    request<{ batch: number; picks: { id: string; number: number }[] }>(
      "POST",
      `/api/v1/sessions/${seg(agent)}/${seg(id)}/browser/picks`,
      { picks },
    ),
  /** records what the person recorded with the Record button, which the
   *  agent reads by the number this answers */
  recordRecording: (agent: string, id: string, recording: object) =>
    request<{ number: number }>("POST", `/api/v1/sessions/${seg(agent)}/${seg(id)}/browser/recordings`, {
      recording,
    }),
  /** the last batch of picks sent to the session, or with `all` every pick
   *  it keeps, and the number the next pick takes, as numbers count across
   *  the session */
  picks: (agent: string, id: string, all = false) =>
    request<{ picks: SentPick[]; dropped: number; next: number }>(
      "GET",
      `/api/v1/sessions/${seg(agent)}/${seg(id)}/browser/picks${all ? "?all=true" : ""}`,
    ),
  /** merges fields into a pick, as after the person checked it again */
  updatePick: (agent: string, id: string, pick: string, fields: object) =>
    request<object>("PATCH", `/api/v1/sessions/${seg(agent)}/${seg(id)}/browser/picks/${seg(pick)}`, fields),
  /** types an unconfirmed message into the agent's terminal again */
  typeMessage: (agent: string, id: string, message: number) =>
    request<void>("POST", `/api/v1/sessions/${seg(agent)}/${seg(id)}/messages/${message}/type`, {}),
  /** deletes a message the agent has not received yet */
  deleteMessage: (agent: string, id: string, message: number) =>
    request<void>("DELETE", `/api/v1/sessions/${seg(agent)}/${seg(id)}/messages/${message}`),
  rounds: (id: string) => request<Review[]>("GET", `/api/v1/reviews/${seg(id)}/rounds`),
  /** the decision on the version the view showed: a review that moved to another since is a conflict */
  decide: (id: string, data: unknown, agentNote: string, bundle?: string) =>
    request<Review>("POST", `/api/v1/reviews/${seg(id)}/decision`, { data, agent_note: agentNote, bundle }),
  withdraw: (id: string, reason?: string) =>
    request<Review>("POST", `/api/v1/reviews/${seg(id)}/withdraw`, reason ? { reason } : {}),
  /** the person's "no, and stop": nothing decided, the agent told */
  discard: (id: string, reason?: string) =>
    request<Review>("POST", `/api/v1/reviews/${seg(id)}/discard`, reason ? { reason } : {}),
  markViewed: (id: string) => request<void>("POST", `/api/v1/reviews/${seg(id)}/viewed`),
  /** stars a round of a review, or removes its star */
  deleteReview: (id: string) => request<{ ids: string[] }>("DELETE", `/api/v1/reviews/${seg(id)}`),
  star: (id: string, starred: boolean) => request<void>(starred ? "PUT" : "DELETE", `/api/v1/reviews/${seg(id)}/star`),
  /** a page of the person's notifications, newest first, that the tab and
   *  the filters keep */
  notifications: (filters: NotificationQuery = {}) =>
    request<NotificationList>(
      "GET",
      `/api/v1/notifications${query({
        ...notificationFilters(filters),
        limit: filters.limit?.toString(),
        offset: filters.offset?.toString(),
      })}`,
    ),
  notificationCounts: (workspace?: string) =>
    request<InboxCounts>(
      "GET",
      `/api/v1/notifications/counts${workspace ? `?workspace=${encodeURIComponent(workspace)}` : ""}`,
    ),
  /** marks a notification read, or unread */
  setNotificationRead: (id: number, read: boolean) =>
    request<void>(read ? "PUT" : "DELETE", `/api/v1/notifications/${id}/read`),
  /** mutes or unmutes a work item's or a session's notifications from its
   *  page, whether or not it has a notification yet */
  setSubjectMuted: (subject: { item: string } | { session: { agent: string; id: string } }, muted: boolean) =>
    request<void>(
      muted ? "PUT" : "DELETE",
      `/api/v1/notifications/of/mute${query(
        "item" in subject ? { item: subject.item } : { session: `${subject.session.agent}/${subject.session.id}` },
      )}`,
    ),
  /** the notification of a work item, by its key, or of a session */
  notificationOf: (subject: { item: string } | { session: { agent: string; id: string } }) =>
    request<Notification>(
      "GET",
      `/api/v1/notifications/of${query(
        "item" in subject ? { item: subject.item } : { session: `${subject.session.agent}/${subject.session.id}` },
      )}`,
    ),
  /** marks a notification done, or takes it out of done */
  setNotificationDone: (id: number, done: boolean) =>
    request<void>(done ? "PUT" : "DELETE", `/api/v1/notifications/${id}/done`),
  /** marks done every read notification that does not wait */
  doneReadNotifications: () => request<{ done: number }>("POST", "/api/v1/notifications/done-read"),
  /** marks read what a list showed, up to the newest event it reflected */
  readNotifications: (filters: NotificationQuery, upTo: number) =>
    request<{ read: number }>("POST", "/api/v1/notifications/read", {
      ...notificationFilters(filters),
      up_to: upTo,
    }),
  events: (id: string) => request<ReviewEvent[]>("GET", `/api/v1/reviews/${seg(id)}/events`),
  plugins: () => request<{ plugins: Plugin[] }>("GET", "/api/v1/plugins"),
  /** what installing a folder or a zip would do, installing nothing */
  inspectPlugin: (body: InstallRequest) => request<Inspection>("POST", "/api/v1/plugins/inspect", body),
  /** installs a folder or a zip, or an official plugin by its id; the plugin's row */
  installPlugin: (body: InstallRequest) => request<Plugin>("POST", "/api/v1/plugins/install", body),
  /** the official plugins the app carries, each with the version installed */
  catalog: () => request<{ format: number; plugins: CatalogEntry[] }>("GET", "/api/v1/plugins/catalog"),
  /** opens a review for the app's frame, moving a pending one to the installed version when it takes it */
  reviewView: async (id: string) => {
    const view = await request<ReviewView>("POST", `/api/v1/reviews/${seg(id)}/view`);
    return { ...view, url: `${await serverUrl()}${view.url}` };
  },
  /** drops the installation; the bundles reviews render with stay with them */
  removePlugin: (name: string) =>
    request<{ removed: string; link: boolean; version: string }>("DELETE", `/api/v1/plugins/${seg(name)}`),
  themes: () => request<{ themes: ThemeEntry[] }>("GET", "/api/v1/themes"),
  createTheme: (id: string, from: string) => request<{ path: string }>("POST", "/api/v1/themes", { id, from }),
  /** the browser extension whose token the page holds, with the scopes it
   *  was granted; refused once the person removed it */
  currentBrowserExtension: () =>
    request<BrowserExtension>("GET", "/api/v1/browser/extension", undefined, { asPerson: true }),
  /** the paired browser extensions, newest first */
  browserExtensions: () =>
    request<{ extensions: BrowserExtension[] }>("GET", "/api/v1/browser/extensions", undefined, { asPerson: true }),
  /** removes a paired browser extension: its token stops working */
  removeBrowserExtension: (id: string) => request<void>("DELETE", `/api/v1/browser/extensions/${seg(id)}`),
  /** the browser tabs shared with a session */
  sharedTabs: (agent: string, id: string) =>
    request<{ tabs: SharedTab[] }>("GET", `/api/v1/sessions/${seg(agent)}/${seg(id)}/browser/tabs`),
  /** stops sharing a browser tab with a session; with `close`, closes a tab the session's agent opened */
  stopSharingTab: (agent: string, id: string, tab: string, { close = false } = {}) =>
    request<void>(
      "DELETE",
      `/api/v1/sessions/${seg(agent)}/${seg(id)}/browser/tabs/${seg(tab)}${close ? "?close=true" : ""}`,
    ),
  /** pairs the extension that asked, with the scopes the person grants */
  approvePairing: (id: string, scopes: string[]) =>
    request<BrowserExtension>("POST", `/api/v1/browser/pairings/${seg(id)}/approve`, { scopes }),
  denyPairing: (id: string) => request<void>("POST", `/api/v1/browser/pairings/${seg(id)}/deny`),
  settings: () => request<ServerSettings>("GET", "/api/v1/settings"),
  patchSettings: (patch: Record<string, unknown>) => request<ServerSettings>("PATCH", "/api/v1/settings", patch),
  telemetry: () => request<TelemetryStatus>("GET", "/api/v1/telemetry"),
  /** keeps an uncaught error as a crash report, while crash reports are on */
  reportCrash: (message: string, stack: string) =>
    request<void>("POST", "/api/v1/telemetry/crashes", { message, stack }),
  /** counts a feature of the window in the usage data, while it is on */
  countFeature: (feature: string) => request<void>("POST", "/api/v1/telemetry/features", { feature }),
  /** the review rendered as markdown by the core, for the clipboard */
  reviewMarkdown: async (id: string) => {
    const response = await fetch(`${await serverUrl()}/api/v1/reviews/${seg(id)}?format=markdown`);
    if (!response.ok) throw new ApiError(response.status, await errorBody(response));
    return response.text();
  },
  /** a file a review carries, its bytes whole: for the view, which asks by name */
  attachmentBytes: async (id: string, name: string) => {
    const response = await fetch(`${await serverUrl()}/api/v1/reviews/${seg(id)}/attachments/${seg(name)}`);
    if (!response.ok) throw new ApiError(response.status, await errorBody(response));
    return response.arrayBuffer();
  },
};

/** Where feedback goes from a browser; the app sends it through its shell. */
/** Subscribes to the server's event stream. Returns a function that closes it. */
/** How soon the app tries the events again after an error: at first soon,
 *  since at startup the window may load before the server listens, then
 *  less often. The browser's own retry waits three seconds. */
const RETRY_FIRST_MS = 250;
const RETRY_MAX_MS = 3000;
/** How long the stream may stay silent before the app opens it again. The
 *  core sends a heartbeat every 15 seconds, but a connection can stop
 *  without an error, as when the core restarts under it, and the browser
 *  then waits forever. */
const SILENT_MS = 45_000;

export function subscribe(handlers: {
  onNotice: (notice: Notice) => void;
  onOpen?: () => void;
  onError?: () => void;
}): () => void {
  let source: EventSource | undefined;
  let closed = false;
  let timer: number | undefined;
  let delay = RETRY_FIRST_MS;
  // the last event seen, so that a new connection catches up from it
  let last: string | null = null;
  // a stream that says nothing, not even the heartbeat, is opened again
  let silence: ReturnType<typeof setTimeout> | undefined;
  let reopen: (() => void) | undefined;
  const heard = () => {
    clearTimeout(silence);
    silence = setTimeout(() => reopen?.(), SILENT_MS);
  };
  const notice = (event: MessageEvent) => {
    heard();
    if (event.lastEventId) last = event.lastEventId;
    try {
      handlers.onNotice(JSON.parse(event.data));
    } catch {
      // a malformed event is dropped; the next refresh catches up
    }
  };
  const connect = (url: string) => {
    if (closed) return;
    source = new EventSource(`${url}/api/v1/events${last ? `?after=${encodeURIComponent(last)}` : ""}`);
    const opened = source;
    reopen = () => {
      if (closed || source !== opened) return;
      opened.close();
      connect(url);
    };
    heard();
    source.onopen = () => {
      delay = RETRY_FIRST_MS;
      heard();
      handlers.onOpen?.();
    };
    source.addEventListener("ping", heard);
    // the app retries itself, sooner than the browser would
    source.onerror = () => {
      handlers.onError?.();
      // the retry below opens the next one; silence must not open another
      clearTimeout(silence);
      source?.close();
      if (closed) return;
      timer = window.setTimeout(() => connect(url), delay);
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    };
    source.onmessage = notice;
    for (const kind of [
      "created",
      "decided",
      "withdrawn",
      "discarded",
      "expired",
      "viewed",
      "plugin_changed",
      "plugins_reloaded",
      "settings_changed",
      "themes_changed",
      "session_status",
      "session_message_sent",
      "session_message_deleted",
      "session_messages_delivered",
      "session_message_state",
      "session_presence",
      "session_turn",
      "session_seen",
      "session_archived",
      "session_unarchived",
      "session_pinned",
      "session_unpinned",
      "session_renamed",
      "session_moved",
      "session_deleted",
      "run_started",
      "run_bound",
      "run_ended",
      "starred",
      "unstarred",
      "projects_changed",
      "repository_added",
      "shells_changed",
      "repository_deleted",
      "review_deleted",
      "item_changed",
      "prefix_changed",
      "item_deleted",
      "history_swept",
      "notification_changed",
      "browser_pairing",
      "browser_extensions_changed",
      "browser_tabs_changed",
      // the stored notices no longer reach back to the last one seen
      "resync",
    ]) {
      source.addEventListener(kind, (event) => notice(event as MessageEvent));
    }
  };
  // the server's address, tried again later when the app cannot give it
  const start = () =>
    serverUrl().then(connect, () => {
      handlers.onError?.();
      if (closed) return;
      timer = window.setTimeout(start, delay);
      delay = Math.min(delay * 2, RETRY_MAX_MS);
    });
  void start();
  return () => {
    closed = true;
    window.clearTimeout(timer);
    clearTimeout(silence);
    source?.close();
  };
}
