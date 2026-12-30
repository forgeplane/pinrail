export type Status = "pending" | "decided" | "withdrawn" | "expired" | "discarded";

export type Origin = {
  repo?: string | null;
  workflow?: string | null;
  run_id?: string | null;
  ref?: string | null;
  url?: string | null;
  /** the folder the agent worked in, as the CLI found it */
  folder?: string | null;
};

/** Where a decision or a discard was made: in the app, with the pinrail
 *  CLI, or by another client of the API. Null when it was recorded before
 *  the app kept this. */
export type Via = "app" | "cli" | "api";

export type Decision = {
  /** the person, for a decision made in the app; otherwise whoever the client named, or nobody */
  decided_by: string | null;
  decided_at: string;
  data: unknown;
  /** what was decided, as the plugin declares it summed up */
  summary?: Summary | null;
  via?: Via | null;
  /** the agent's session that decided with the CLI, if any */
  session?: string | null;
};

/** The fixed set of colours a plugin's summary may use. */
export type Tone = "danger" | "warning" | "info" | "success" | "neutral";

/** A review summed up as its plugin declares: counts, and for an outcome
 *  the overall verdict. The core derives it; nothing reads the payload. */
export type Summary = {
  counts: { label: string; count: number; tone: Tone }[];
  verdict?: { label: string; tone: Tone };
};

/** A plugin's review, questions an agent asked with `pinrail ask`, or a
 *  feedback report an agent sent with `pinrail feedback`. */
export type Kind = "review" | "question" | "feedback";

export type Review = {
  id: string;
  kind: Kind;
  /** the plugin's name, such as list; empty for questions */
  plugin: string;
  /** the exact version it was submitted to, such as 1.2.0 */
  plugin_version: string;
  /** the bundle it was submitted to, which it renders with */
  plugin_bundle: string | null;
  title: string;
  origin: Origin;
  requested_by: string | null;
  /** the agent's session the review was submitted from, if the CLI knew it */
  session?: string | null;
  created_at: string;
  expires_at: string | null;
  revises: string | null;
  summary: Summary | null;
  status: Status;
  decision: Decision | null;
  agent_note: string | null;
  withdrawn_at: string | null;
  withdrawn_reason: string | null;
  /** who withdrew it, the client used, and the agent's session */
  withdrawn_by?: string | null;
  withdrawn_via?: Via | null;
  withdrawn_session?: string | null;
  /** the person's "no, and stop", with who and why */
  discarded_at: string | null;
  discarded_by: string | null;
  discarded_reason: string | null;
  discarded_via?: Via | null;
  discarded_session?: string | null;
  /** present on single-review responses, absent in listings */
  payload?: unknown;
  /** the files the review carries; on single-review responses only, as the payload */
  attachments?: Attachment[];
  /** how many files it carries and their bytes: on every review, listings too */
  attachments_total?: { count: number; bytes: number };
  /** when the person starred this round, if they did */
  starred_at?: string | null;
  /** whether any round of the review is starred */
  starred?: boolean;
  /** the project its repository is in */
  project?: ProjectRef | null;
  /** the work items it belongs to, which every round shares */
  items?: ItemTag[];
};

/** A work item a review belongs to, as the review carries it. */
export type ItemTag = { id: string; key: string; title: string };

/** A project as a review or a session names it. */
export type ProjectRef = {
  id: string;
  name: string;
  /** its avatar's colour and emoji, when the person chose them */
  color?: string | null;
  emoji?: string | null;
  /** the hash of its avatar's PNG, when the person chose one */
  image?: string | null;
};

/** A repository the app knows, with what it holds. */
export type ProjectRepo = {
  repo: string;
  /** the workspace it is in */
  workspace_id: string;
  /** its sessions that are not archived */
  sessions: number;
  /** its work items that are open or in progress */
  open_items: number;
  /** its questions and reviews that wait for the person */
  waiting: number;
  /** its latest session activity or review */
  last_at: string | null;
  /** the prefix of its work items' keys, once it has one */
  prefix?: string | null;
};

/** A named set of repositories the inbox and the sidebar can group by. */
export type Project = {
  id: string;
  name: string;
  /** a line on what the project is, if the person wrote one */
  description: string | null;
  /** its avatar's colour and emoji, when the person chose them */
  color: string | null;
  emoji: string | null;
  image: string | null;
  /** the workspace it and its repositories are in */
  workspace_id: string;
  created_at: string;
  repos: ProjectRepo[];
  sessions: number;
  waiting: number;
  last_at: string | null;
};

/** A set of projects and repositories, such as Work or Personal, that the
 *  app shows one at a time. */
export type Workspace = {
  id: string;
  name: string;
  /** its avatar's colour and emoji or letters */
  color: string | null;
  emoji: string | null;
  /** whether it takes the repositories the core sees for the first time */
  default: boolean;
  /** whether its notifications reach the person while another workspace is selected */
  notify: "all" | "none";
  projects: number;
  repos: number;
};

/** The projects by name, the repositories in none, and the workspaces in
 *  the person's order. */
export type ProjectsListing = {
  projects: Project[];
  loose: ProjectRepo[];
  workspaces: Workspace[];
  /** the prefixes of old keys that still find an item, each with the highest
   *  number it has given; missing from an older core */
  old_prefixes?: Record<string, number>;
  /** the repositories whose checkout has another name now, with what is still
   *  under the old one; missing from an older core */
  renamed?: RenamedRepo[];
};

/** What moves when a repository is merged into another one. */
export type RepoMerge = {
  items: number;
  /** reviews and questions, each counted once whatever its rounds */
  reviews: number;
  sessions: number;
  /** the prefix of its items' keys */
  prefix: string | null;
  /** the prefix the keys get, or null when they stay the same */
  new_prefix: string | null;
};

export type RenamedRepo = RepoMerge & { from: string; to: string; folder: string };

/** What a plugin takes: kinds as `.ext` or media types, and its limits. */
export type AttachmentRules = {
  accept: string[];
  max_size?: number;
  max_count?: number;
};

/** A file sent beside a review's payload, which names it {"$attachment": name}. */
export type Attachment = {
  name: string;
  size: number;
  media_type: string;
  sha256: string;
};

/** A page of reviews: the total that match, the cursor to the next page, and
 *  with `include=facets` what the filter menus can offer. */
/** One question of those an agent asked, as its payload holds it. */
export type Question = {
  id: string;
  question: string;
  answer: "text" | "choice" | "choices" | "yes-no";
  choices?: string[];
  recommended?: string;
  context?: string;
  /** the files of the question set that belong to this question */
  files?: string[];
};

/** The answer to one question, as the decision holds it: one of text,
 *  choice, choices, yes or unanswered, and a note. */
export type Answer = {
  id: string;
  text?: string;
  choice?: string;
  choices?: string[];
  yes?: boolean;
  unanswered?: true;
  note?: string;
};

/** A stage an agent started, as the stage search finds it. */
export type Stage = { id: number; agent: string; session: string; text: string; at: string; repo: string | null };

/** A chemical element, which names sessions, as the periodic table shows it:
 *  rows 1 to 7 are the periods, rows 9 and 10 the lanthanides and actinides. */
export type Element = {
  number: number;
  symbol: string;
  name: string;
  category: string;
  rarity: "common" | "uncommon" | "rare" | "legendary";
  row: number;
  column: number;
  description: string;
  /** how many sessions it names, archived ones included */
  sessions?: number;
};

/** An agent's session, as the reviews and questions it sent make it. */
export type Session = {
  agent: string;
  /** Pinrail's id for the session, `ses_…` */
  id: string;
  /** the agent's own id for the session, which its resume takes; null
   *  until an agent that chooses it reports it */
  agent_session: string | null;
  repo: string | null;
  ref: string | null;
  /** the folder the agent works in, as the CLI found it */
  folder: string | null;
  /** a session started with no folder of the person's, in one Pinrail made */
  chat?: boolean;
  /** the repository a chat's agent was last seen working in, and whether the
   *  person chose to keep the session as a chat */
  chat_repo?: { repo: string; ref: string | null; folder: string; kept: boolean } | null;
  /** what the agent last said it is doing */
  status: SessionStatus | null;
  /** the stage the agent last said it started */
  title: string | null;
  /** the name the person gave the session, if they did */
  name?: string | null;
  /** the name Pinrail derives from the session's id, such as Happy
   *  Hydrogen, and the atomic number of its element */
  generated_name?: string | null;
  element?: number | null;
  /** when the session was archived, if it is */
  archived_at?: string | null;
  /** when the person pinned the session, if they did: pinned sessions are
   *  listed first, in the order they were pinned */
  pinned_at?: string | null;
  /** the project its repository is in */
  project?: ProjectRef | null;
  first_at: string;
  last_at: string;
  total: { questions: number; reviews: number };
  waiting: { questions: number; reviews: number };
  /** the attention the session asks of the person */
  attention?: Attention;
  /** the session of the agent that started it with `pinrail start` */
  /** the session that started it, with the name it is shown by in its thread */
  parent?: { agent: string; id: string; name?: string } | null;
  /** whether Pinrail can resume the session, and also while it still runs
   *  in another terminal, as its agent allows */
  resume?: { resume: boolean; while_running: boolean };
  /** whether Pinrail can type a message into its agent's terminal */
  types?: boolean;
  /** what its agent's hooks reported, if they ever did */
  presence?: Presence | null;
  /** the id of the server its latest run is on, whose paths its folder
   *  names, or null on this computer */
  host?: string | null;
  /** how its latest run ended; null while it runs, or when Pinrail never
   *  ran the session */
  run_end?: { reason: string; exit_code: number | null; exit_signal: string | null } | null;
};

/** Whether a session needs the person, finished since they last looked,
 *  works, idles, stopped, or is not known. */
export type Attention = "needs_you" | "finished" | "working" | "idle" | "stopped" | "unknown";

/** What an agent's hooks reported about its session. */
export type Presence = {
  state: "working" | "needs_input" | "idle" | "stopped";
  wait: { kind: "permission" | "question" | "auth"; tool: string | null; summary: string | null } | null;
  stop_reason: string | null;
  /** when the state began */
  since: string;
  /** the number of the latest turn, and when it began */
  turn: number;
  turn_started: string | null;
  /** when a turn last ended done or failed, and when the person last saw the session */
  finished_at: string | null;
  seen_at: string | null;
  /** the last report */
  updated_at: string;
  attention: Attention;
};

export type ReviewListing = {
  reviews: Review[];
  total: number;
  has_more: boolean;
  next_cursor: string | null;
  facets?: { plugins: string[]; repos: string[]; unassigned: boolean };
};

export type Plugin = {
  /** the name agents, settings and reviews know it by */
  name: string;
  /** the version new reviews use, such as 1.2.0 */
  version: string;
  title: string;
  path: string;
  dev: boolean;
  /** the markup of the plugin's icon.svg, when it has one */
  icon: string | null;
  usable: boolean;
  error: string | null;
  /** the plugin's own settings, as the manifest declares them; null when it declares none */
  settings_schema: SettingsSchema | null;
  /** why a declared schema was dropped */
  settings_error: string | null;
  /** the values as they stand: defaults under what someone changed */
  settings: Record<string, unknown> | null;
  /** the keys the view answers, as the manifest declares them */
  shortcuts: PluginShortcut[];
  shortcuts_error: string | null;
  /** what the view may ask the app to do beyond the protocol, as far as this
   *  Pinrail grants it, such as "clipboard"; the app offers each only to a
   *  plugin that declares it */
  capabilities?: string[];
  capabilities_error?: string | null;
  /** the files it takes beside a payload, as the manifest declares them; null for none */
  attachments?: AttachmentRules | null;
  /** the names of the sample reviews it ships, which anyone can send to see it, in order */
  samples?: string[];
  /** why each sample that did not load was dropped */
  sample_errors?: string[];
  /** how the payload schema's file fields disagree with the manifest's attachments */
  attachment_errors?: string[];
  /** what it tells the agents that ask with it, from its `skill/` folder */
  skill?: { name?: string | null; description: string; files: string[] } | null;
  /** why a skill it has could not be used */
  skill_error?: string | null;
  /** how it got here; null for a bundle loaded for a review */
  install: PluginInstall | null;
  /** the newer version an official plugin can be updated to, if any */
  update?: string | null;
};

/** An official plugin the app carries, as the registry's index lists one. */
export type CatalogEntry = {
  /** `forgeplane/<name>` */
  id: string;
  name: string;
  version: string;
  title: string;
  description: string | null;
  use_when: string | null;
  icon: string | null;
  official: boolean;
  /** selected by the setup */
  recommended: boolean;
  /** the version installed from here, if any */
  installed: string | null;
  /** the Pinrail version it needs, when this one is older */
  needs: string | null;
};

/** Where an installed plugin came from, and the bundle new reviews use. */
export type PluginInstall = {
  /** `index` for an official plugin, installed by its id; else a folder or a zip on disk */
  source_kind: "index" | "folder" | "archive";
  /** the official plugin's id, such as `forgeplane/list`, or the folder or the zip as a full path */
  source: string;
  /** served live from its folder rather than copied */
  link: boolean;
  /** the bundle new reviews render with; null for a link */
  bundle: string | null;
  /** the bundle's files no longer match its listing */
  modified: boolean;
  /** a linked folder changed since it was stored; the next use stores it */
  folder_changed: boolean;
  /** the person allowed its skill to reach the agents */
  skill_allowed?: boolean;
  installed_at: string;
  updated_at: string;
};

/** A review opened for the app's frame: the review, moved to the version
 *  of its plugin installed now when that version takes it; the bundle it
 *  renders with and its view's address; and `refused` when the installed
 *  version does not take it, saying why. */
export type ReviewView = {
  url: string;
  bundle: string;
  plugin: Plugin;
  review: Review;
  refused: string | null;
  /** the bundle the plugin's installation holds now */
  installed: string | null;
};

/** What installing a source would do, as the core reports it before anything runs. */
export type Inspection = {
  /** the name it would install under */
  name: string;
  version: string;
  title: string;
  icon: string | null;
  source_kind: "folder" | "archive";
  /** the folder or the zip, as a full path */
  source: string;
  link: boolean;
  /** the files it would take beside a payload; null for none */
  attachments?: AttachmentRules | null;
  /** what is installed under the name already, which installing replaces */
  installed: {
    version: string;
    source_kind: "index" | "folder" | "archive";
    source: string;
    link: boolean;
    unchanged: boolean;
    /** whether the sites the plugin may open stay allowed */
    links_kept: boolean;
  } | null;
  /** the source is older than what is installed */
  older: boolean;
};

export type PluginShortcut = { keys: string; does: string; group?: string };

/** A flat JSON Schema: one row per property, each a scalar with a default. */
export type SettingsSchema = { properties: Record<string, SettingProperty> };
export type SettingProperty = {
  type: "boolean" | "string" | "integer" | "number";
  title?: string;
  description?: string;
  default: unknown;
  enum?: unknown[];
  oneOf?: { const: unknown; title?: string }[];
  minimum?: number;
  maximum?: number;
};

export type Violation = { path: string; message: string };

export type ReviewEvent = {
  id: number;
  review_id: string | null;
  kind: string;
  actor: string | null;
  at: string;
  attrs: unknown;
};

/** Who caused an event. */
export type NoticeActor =
  { kind: "person"; name: string } | { kind: "agent"; name: string; session: string | null } | { kind: "system" };

/** What an event is about. */
export type NoticeSubject =
  | { kind: "review"; id: string }
  | { kind: "item"; id: string; key: string }
  | { kind: "session"; id: string; agent: string };

/** A browser extension's request to be paired, as `browser_pairing`
 *  notices give it. */
export type BrowserPairing = {
  id: string;
  /** the extension's name, such as "Pinrail" */
  name: string;
  /** the browser and system it runs in, such as "Chrome on macOS" */
  browser: string;
  origin: string;
  /** the scopes the extension asks for */
  scopes: string[];
  /** the code the extension shows, for the person to compare */
  code: string;
  expires_at: string;
  state: "pending" | "approved" | "denied" | "expired";
};

/** A browser tab that the person shares with a session through the extension. */
export type SharedTab = {
  /** the browser's id of the tab */
  id: string;
  url: string;
  title: string;
  /** `paused` after the tab moved to another site, until the person confirms */
  state: "shared" | "paused";
  /** whether the agent may change the page */
  actions: boolean;
  /** whether the agent opened the tab, with `pinrail browser open` */
  own?: boolean;
  /** the framework the page is a development build of, such as `react` */
  framework?: string | null;
  /** whether the extension that shares it is connected */
  connected: boolean;
  shared_at: string;
};

/** A paired browser extension. */
export type BrowserExtension = {
  id: string;
  name: string;
  browser: string;
  origin: string;
  /** the scopes the person granted */
  scopes: string[];
  created_at: string;
  last_used_at: string | null;
};

export type Notice = {
  /** 0 for a notice that is not stored, such as shells_changed */
  event_id: number;
  kind: string;
  /** when the event was recorded */
  at: string | null;
  /** who caused it; null when that was not recorded */
  actor: NoticeActor | null;
  /** what it is about; null for none */
  subject: NoticeSubject | null;
  review_id: string | null;
  review: Review | null;
  /** for browser_pairing: the pairing and where it stands */
  pairing?: BrowserPairing;
  /** for settings_changed: the settings that changed, as JSON pointers */
  keys?: string[];
  /** for session_status: the session and the status the agent reported;
   *  for session_renamed: the person's name for it, or null; for
   *  browser_tabs_changed: the session whose shared tabs changed */
  session?: {
    agent: string;
    id: string;
    status: SessionStatus;
    name?: string | null;
  };
  /** for item_changed and item_deleted: the item, and the agent and session
   *  that changed it when an agent did; for prefix_changed: the repository
   *  and its new prefix */
  item?: NoticeItem | { repo: string; prefix: string };
  /** for repository_added: the repository seen for the first time, and the
   *  workspace it went into */
  repository?: { repo: string; workspace_id: string | null };
  /** for run_started, run_bound and run_ended: the run; for run_bound
   *  also the session it is in now and the one it left */
  run?: {
    run: string;
    session?: { agent: string; id: string; agent_session: string | null } | null;
    previous?: { agent: string; id: string } | null;
  };
  /** the person's notification the event changed, as the list gives it,
   *  on a live notice alone */
  notification?: Notification;
  /** how many notifications wait and are unread, with a notification */
  counts?: InboxCounts;
};

/** Why a notification was added: the reason of its latest event. */
export type NotificationReason =
  | "review_requested"
  | "new_round"
  | "question_asked"
  | "permission_requested"
  | "input_requested"
  | "review_withdrawn"
  | "review_expired"
  | "item_added"
  | "item_commented"
  | "item_closed"
  | "item_claimed"
  | "item_changed"
  | "agent_finished"
  | "agent_failed"
  | "agent_stopped"
  | "agent_note";

/** One of the person's notifications: its subject as it is now, the reason
 *  and actor of its latest event, and its read and done state. */
export type Notification = {
  id: number;
  subject:
    | { kind: "item"; item: { id: string; key: string; title: string; status: ItemStatus } }
    | { kind: "review"; review: Review }
    | { kind: "session"; session: Session };
  repo: string | null;
  project: ProjectRef | null;
  reason: NotificationReason;
  waiting: boolean;
  actor: NoticeActor | null;
  summary: string | null;
  /** how many events came after the one the person saw */
  unread: number;
  read: boolean;
  done: boolean;
  muted: boolean;
  last_event: number;
  /** the last event the person saw; the new ones come after it */
  read_event: number;
  /** what changed since the person last looked, which the row's line says */
  new?: NotificationNew;
  updated_at: string;
};

/** What changed on a notification's subject since the person last looked:
 *  for a work item, the sub-items added, the comments and the other
 *  changes, which came last, and its parent; for a session, the turns
 *  finished since it was seen and the first line of the last reply. */
export type NotificationNew = {
  sub_items: number;
  sub_item: { key: string; title: string } | null;
  breakdown: boolean;
  comments: number;
  authors: string[];
  comment: string | null;
  changes: number;
  latest: "sub_item" | "comment" | "change" | null;
  parent: string | null;
  turns: number;
  reply: string | null;
};

/** How many notifications wait for the person, and how many are unread. */
export type InboxCounts = { waiting: number; unread: number };

/** A page of notifications, with how many the list holds, the counts, and
 *  the newest event the list reflects, which Mark all as read takes. */
export type NotificationList = {
  notifications: Notification[];
  total: number;
  /** each tab's count of what the filters keep */
  counts: InboxCounts;
  /** the counts of every notification */
  all?: InboxCounts;
  up_to: number;
};

/** The notifications a list shows. */
export type NotificationTab = "waiting" | "unread" | "updates" | "all";

/** What changed on a work item, on an item_changed notice. */
export type ItemChange =
  | "created"
  | "edited"
  | "commented"
  | "comment_edited"
  | "comment_deleted"
  | "status"
  | "held"
  | "claimed"
  | "released"
  | "queued"
  | "unqueued"
  | "moved"
  | "parent"
  | "depends"
  | "files"
  | "reviews";

/** The item an item_changed or item_deleted notice is about: its key, the
 *  agent and session that changed it when an agent did, and on
 *  item_changed what changed. A status change gives `from` and `to`, a
 *  comment its id and the start of its text, and a new sub-item its
 *  parent's key. */
export type NoticeItem = {
  id: string;
  key: string;
  agent: string | null;
  session: string | null;
  change?: ItemChange;
  from?: string;
  to?: string;
  comment?: string;
  excerpt?: string;
  parent?: string;
};

/** What an agent said it is doing, with `pinrail status`. */
/** A file a note carries. */
export type NoteAttachment = { name: string; size: number; media_type: string };

/** A turn of a session's agent, as its hooks report it: the prompt and
 *  the reply as excerpts, kept while /runtime/record_turns is on. */
export type SessionTurn = {
  turn: number;
  agent_turn: string | null;
  started_at: string;
  ended_at: string | null;
  /** done, failed, interrupted (by the person) or ended */
  end_kind: string | null;
  prompt: string | null;
  prompt_cut: boolean;
  /** the latest reply, where the turn ended */
  reply: string | null;
  reply_cut: boolean;
  /** every reply, oldest first: more than one when the turn went on after
   *  it finished, as when a background job ends */
  replies?: { at: string; text: string; cut: boolean }[];
  /** the messages the person queued in the agent's terminal while it
   *  worked on the turn, oldest first, each with when it was queued and
   *  when the agent took it, as a tool call finished or the turn ended */
  queued?: { at: string; text: string; cut: boolean; taken_at?: string | null }[];
};

export type SessionStatus = {
  id: number;
  text: string;
  /** a step of the agent's work, the start of a task, which names the
   *  session, the end of its work, or a note, whose text is Markdown */
  kind: "step" | "start" | "done" | "note";
  at: string;
  /** the files a note carries, by name */
  attachments?: NoteAttachment[];
};

/** A message the person sent the agent from its session's thread: queued
 *  until the agent reports a status, which delivers it. */
export type SessionMessage = {
  id: number;
  text: string;
  sent_by: string;
  sent_at: string;
  /** when the agent received it; null until then */
  delivered_at: string | null;
  /** queued, claimed, typing, unconfirmed, typed or delivered */
  state?: "queued" | "claimed" | "typing" | "unconfirmed" | "typed" | "delivered";
  /** type, into the terminal of an agent Pinrail runs, or queue, for its
   *  next status */
  route?: "type" | "queue" | null;
  /** why a message to type waits */
  held?: "starting" | "working" | "needs_input" | "not_foreground" | null;
  /** the session of the agent that sent it with `pinrail send`, with the
   *  name it is shown by and what it is to the session that received it;
   *  null for a message from the person */
  from?: {
    agent: string;
    id: string;
    name?: string | null;
    relation?: "parent" | "child" | "sibling" | "other";
  } | null;
  /** the sessions under this one that the person sent it to as well */
  also_to?: NamedSession[];
};

/** A session with the names it goes by: the one it is shown by, and the
 *  handle the agent that started it gave it. */
export type NamedSession = {
  agent: string;
  id: string;
  name: string | null;
  handle: string | null;
};

/** The web origins a plugin may open without asking, while it stays
 *  installed from the source it had when they were allowed. */
export type LinkPermission = { source: string; origins: string[] };

/** What /api/v1/settings returns; the shell reads the keys it applies. */
/** A theme as the core lists it. A file with an `error` has no scheme and cannot be chosen. */
export type ThemeEntry = {
  id: string;
  name: string;
  scheme: "dark" | "light" | null;
  source: "bundled" | "user";
  shell: Record<string, string>;
  plugin: Record<string, string>;
  warnings: string[];
  error: string | null;
};

/** How tables in Markdown look, and how wide they are. */
export type TableStyle = "bordered" | "lines" | "striped";
export type TableWidth = "fit" | "full";

export type ServerSettings = {
  appearance: {
    theme: "system" | "dark" | "light";
    dark_theme: string;
    light_theme: string;
    text_size: "small" | "default" | "large";
    tables: TableStyle;
    table_width: TableWidth;
    element_tiles: boolean;
  };
  sidebar: { open: boolean; sessions?: Partial<SidebarSessionChoices & { collapsed: string[] }> };
  close_window: "hide" | "quit";
  menu_bar_icon: boolean;
  notifications: {
    enabled: boolean;
    paused_until: string | null;
    sound: boolean;
    muted_plugins: string[];
    quiet_hours?: { from: string; to: string } | null;
    announce?: Partial<Record<string, boolean>>;
  };
  shortcut: { global: string; global_opens: "oldest" | "inbox" };
  inbox?: {
    muted_repos?: string[];
    open_in: "panel" | "page";
    done_read?: "return" | "day" | "week";
    layout?: "project" | "repository" | "list";
    show?: {
      item_added?: boolean;
      item_commented?: boolean;
      item_closed?: boolean;
      item_claimed?: boolean;
      item_changed?: boolean;
      agent_finished?: boolean;
      agent_stopped?: boolean;
      agent_note?: boolean;
      review_ended?: boolean;
    };
  };
  sessions?: { layout?: "project" | "repository" | "list" };
  /** the workspace the app shows, by its id, or `all` */
  workspaces?: { selected?: string };
  items?: {
    layout?: "project" | "repository" | "list";
    nesting?: "nested" | "flat";
    ordering?: "oldest" | "newest" | "updated" | "status" | "title";
    fold_closed?: boolean;
    show_next?: boolean;
    close_parents?: boolean;
    count_nested?: boolean;
    search?: "title" | "text";
  };
  whats_new?: { seen: string | null };
  /** each plugin's own settings, only the values someone changed */
  plugins: Record<string, Record<string, unknown>>;
  /** each plugin's permission to open links without asking */
  links?: Record<string, LinkPermission>;
  /** the loopback server's port; applies at the next start */
  port: number;
  /** how long ended reviews are kept, in days; null keeps them forever */
  history: { keep_days: number | null };
  /** look for a new version at start and every few hours */
  updates?: { check: boolean };
  /** let agents open tabs of their own in the person's browser */
  browser?: { agent_tabs: boolean };
  /** update the connected agents when the app starts, and each agent's
   *  arguments for every start */
  agents?: { auto_update: boolean; args?: Record<string, string> };
  /** the welcome screen was closed */
  welcome?: { seen: boolean };
  /** usage data and crash reports, and when the notice about them was shown */
  telemetry?: { usage: boolean; crashes: boolean; notice_shown: string | null };
  /** what happens to an agent's feedback report */
  feedback?: { from_agents: "ask" | "send" | "off" };
  runtime?: {
    terminal?: {
      renderer?: string[];
      option_as_meta?: "off" | "left" | "right" | "both";
      screen_reader?: boolean;
      clipboard_write?: boolean;
    };
    default_view?: "last" | "summary" | "terminal" | "split";
    new_run_view?: "summary" | "terminal" | "split";
    on_quit?: "ask" | "keep" | "stop";
  };
  [key: string]: unknown;
};

/** Where usage data stands, as `GET /api/v1/telemetry` answers. */
export type TelemetryStatus = {
  usage: boolean;
  crashes: boolean;
  /** the environment variable that turns telemetry off, if one is set */
  off_by: string | null;
  notice_shown: string | null;
  install: string | null;
  session: string;
  waiting: unknown[];
  sent: unknown[];
  /** the crash report waiting to be sent at the next start */
  crash: unknown | null;
};

export type Info = {
  version: string;
  data_dir: string;
  port: number;
  pid: number;
  started_at: string;
  user: string;
  /** the files stored beside reviews */
  attachments?: { count: number; bytes: number };
};

/** Where a work item stands; blocked and ready are derived from its relations. */
export type ItemStatus = "open" | "in_progress" | "on_hold" | "done" | "cancelled";

/** A work item as the lists give it. */
export type WorkItem = {
  id: string;
  /** its repository's prefix and its number, such as PIN-42 */
  key: string;
  number: number;
  repo: string;
  title: string;
  /** its description: left out of the lists, which show none */
  body?: string;
  status: ItemStatus;
  /** the parent's key */
  parent: string | null;
  link: string | null;
  /** the agent and session holding it, while it is in progress */
  claim: { agent: string; session: string | null; agent_session?: string | null } | null;
  /** `person`, or the agent's name */
  created_by: string;
  created_session: string | null;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  /** its own sub-items: how many, how many closed and how many in progress */
  /** its own sub-items, and `all`, every item under it at any depth, when
   *  some of its sub-items have sub-items too */
  sub_items: {
    total: number;
    closed: number;
    in_progress: number;
    all?: { total: number; closed: number; in_progress: number };
  };
  /** the keys of what it waits for */
  blocked_by: string[];
  blocked: boolean;
  ready: boolean;
  project: ProjectRef | null;
  /** how many of its reviews and questions wait on the person */
  waiting: number;
  /** its place in the person's queue, from 1, or null when it is not queued */
  queue: number | null;
};

/** A work item a search found, with where it matched best. */
export type FoundItem = WorkItem & {
  /** how well it matched: higher is better */
  score: number;
  matched: "key" | "title" | "body" | "comment";
  /** the words around the match, each matched word in brackets */
  snippet: string | null;
};

/** An item another is related to. */
export type RelatedItem = { id: string; key: string; title: string; status: ItemStatus };

/** A file of an item's description or of a comment. */
export type ItemFile = { name: string; sha256: string; size: number; media_type: string };

/** A comment on a work item, by the person or an agent. */
export type ItemComment = {
  id: string;
  body: string;
  /** `person`, or the agent's name */
  author: string;
  session: string | null;
  created_at: string;
  edited_at: string | null;
  files: ItemFile[];
};

/** A comment a session's agent wrote on a work item, which its thread shows. */
export type SessionComment = ItemComment & {
  item: ItemTag;
};

/** What a session's agent did to a work item, which its thread shows as a
 *  line: added it, claimed or released it, or changed its status. */
export type SessionItemEvent = Extract<ItemEntry, { type: "event" }> & { item: ItemTag };

/** What happened to an item, oldest first: changes, and the comments among them. */
export type ItemEntry =
  | {
      type: "event";
      id: number;
      kind: string;
      actor: string;
      session: string | null;
      at: string;
      attrs: Record<string, unknown> | null;
    }
  | (ItemComment & { type: "comment" });

/** A work item with everything about it, as its panel shows it. */
export type ItemDetail = WorkItem & {
  body: string;
  ancestors: { key: string; title: string }[];
  depends_on: RelatedItem[];
  blocks: RelatedItem[];
  sub_items_list: RelatedItem[];
  files: ItemFile[];
  reviews: {
    id: string;
    title: string;
    plugin: string;
    kind: Kind;
    status: Status;
    requested_by: string | null;
    /** the agent's session it was sent from */
    session: string | null;
    created_at: string;
  }[];
  /** the sessions that worked on it, by Pinrail's id, with the agent's own */
  sessions: {
    agent: string;
    session: string;
    agent_session: string | null;
    status: string | null;
    /** the session's name, else the task it last started, else its generated name */
    label: string | null;
    last_at: string | null;
  }[];
  timeline: ItemEntry[];
};

/** A file uploaded to the core's attachments, as `PUT /api/v1/attachments`
 *  answers it. */
export type Attached = { sha256: string; size: number; media_type: string };

/** How the sidebar groups its sessions. */
export type SidebarGrouping = "project" | "repository" | "status" | "updated" | "none";
/** How the sidebar orders its sessions. */
export type SidebarOrdering = "status" | "updated";
/** The details a session's second line in the sidebar can show. */
export type SidebarDetail = "activity" | "status" | "repo" | "branch" | "agent";
/** The states the sidebar lists and filters by; an unknown session is
 *  listed as idle. */
export type ListedState = "needs_you" | "finished" | "working" | "idle" | "stopped";

/** The sidebar's choices for its list of sessions, as the settings keep them. */
export type SidebarSessionChoices = {
  grouping: SidebarGrouping;
  ordering: SidebarOrdering;
  show_details: boolean;
  details: SidebarDetail[];
  show_reviews: boolean;
  /** list the sessions an agent started under that agent's session */
  nest: boolean;
  /** agents to list; none lists every agent */
  agents: string[];
  /** repositories to list, with "-" for none, and projects as
   *  "project:<id>"; none lists every one */
  repos: string[];
  /** states to list; none lists every state */
  states: ListedState[];
  /** list the archived sessions too */
  archived: boolean;
};

/** A pick sent from the browser extension, as the core keeps it: the
 *  extension's pick, with what the core and the panel added. */
export type SentPick = {
  id: string;
  batch: number;
  number: number;
  at: string;
  kind: "element" | "region";
  selector?: string;
  comment?: string;
  /** the element's part of the screenshot sent, a session file's path */
  screenshot?: string | null;
  /** the page's screenshot with the markers */
  page_screenshot?: string | null;
  /** the browser's id of the tab the pick came from */
  tab_id?: number;
  page?: { url: string; title: string };
  rect?: { x: number; y: number; width: number; height: number };
  /** the last check: the element's part of a new screenshot, or that its selector matches nothing */
  checked?: { at: string; screenshot: string | null; lost: boolean };
  [field: string]: unknown;
};
