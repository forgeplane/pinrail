//! `settings.json` in the data directory: what a person can change about the
//! app. The core owns it — defaults, validation, an atomic write — and
//! notices an edit made outside the app. Unknown keys in the file are kept
//! as they are, so a newer file survives an older app.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::SystemTime;

use serde_json::{Map, Value, json};

use super::{AGENT_ARGS, LINKS, PLUGINS};
use crate::error::{Error, Violation};

const FILE: &str = "settings.json";
/// The most days history.keep_days takes: a hundred years.
const MAX_DAYS: u64 = 36_500;

/// What a leaf may hold.
#[derive(Debug, Clone, Copy)]
enum Kind {
    Bool,
    Enum(&'static [&'static str]),
    /// a non-empty string
    Text,
    /// an RFC 3339 timestamp, or null
    NullableTime,
    /// a list of non-empty strings
    TextList,
    /// {from: "HH:MM", to: "HH:MM"}, or null
    NullableHours,
    Port,
    /// a positive integer, or null
    NullableDays,
    /// a version such as 0.3.0, or null
    NullableVersion,
    /// the id of a theme, which need not exist: its file may arrive later
    ThemeId,
}

/// A setting: its JSON pointer, its kind, its default, and one line saying
/// what it does, for the settings reference in the docs.
type Leaf = (&'static str, Kind, fn() -> Value, &'static str);

/// Every setting, its kind, its default and what it does. Paths are JSON
/// pointers.
const LEAVES: &[Leaf] = &[
    (
        "/appearance/theme",
        Kind::Enum(&["system", "dark", "light"]),
        || json!("system"),
        "The colour scheme of the app and of every plugin view. `system` follows the operating system.",
    ),
    (
        "/appearance/dark_theme",
        Kind::ThemeId,
        || json!("dark"),
        "The theme used in the dark colour scheme.",
    ),
    (
        "/appearance/light_theme",
        Kind::ThemeId,
        || json!("light"),
        "The theme used in the light colour scheme.",
    ),
    (
        "/appearance/text_size",
        Kind::Enum(&["small", "default", "large"]),
        || json!("default"),
        "The size of the interface's text.",
    ),
    (
        "/appearance/tables",
        Kind::Enum(&["bordered", "lines", "striped"]),
        || json!("bordered"),
        "How tables look in messages, notes and work item descriptions: a border around every cell, lines between rows, or striped rows.",
    ),
    (
        "/appearance/table_width",
        Kind::Enum(&["fit", "full"]),
        || json!("fit"),
        "The width of those tables: as wide as their content, or the full width of the text.",
    ),
    (
        "/appearance/element_tiles",
        Kind::Bool,
        || json!(false),
        "Show the chemical element each session is named after, and the periodic table.",
    ),
    (
        "/autostart",
        Kind::Bool,
        || json!(false),
        "Start Pinrail when you log in.",
    ),
    (
        "/close_window",
        Kind::Enum(&["hide", "quit"]),
        || json!("hide"),
        "What closing the window does: hide it and keep running in the menu bar, or quit.",
    ),
    (
        "/inbox/open_in",
        Kind::Enum(&["panel", "page"]),
        || json!("panel"),
        "Where the inbox opens a review: in a panel beside the list, or as a page of its own.",
    ),
    (
        "/inbox/done_read",
        Kind::Enum(&["return", "day", "week"]),
        || json!("week"),
        "When the inbox marks a read update done: when you return to the inbox, after a day, or after a week.",
    ),
    (
        "/inbox/layout",
        Kind::Enum(&["project", "repository", "list"]),
        || json!("repository"),
        "How the inbox lists what waits: grouped by project, grouped by repository, or in one list, newest first.",
    ),
    (
        "/workspaces/selected",
        Kind::Text,
        || json!("all"),
        "The workspace the app shows, by its id, or `all` for every workspace.",
    ),
    (
        "/sessions/layout",
        Kind::Enum(&["project", "repository", "list"]),
        || json!("list"),
        "How the Sessions page lists the sessions: grouped by project, grouped by repository, or in one list.",
    ),
    (
        "/items/layout",
        Kind::Enum(&["project", "repository", "list"]),
        || json!("project"),
        "How the Work items page lists the items: grouped by project, grouped by repository, or in one list.",
    ),
    (
        "/items/nesting",
        Kind::Enum(&["nested", "flat"]),
        || json!("nested"),
        "How the Work items page shows sub-items: nested under their parent, or each as a row of its own.",
    ),
    (
        "/items/show_next",
        Kind::Bool,
        || json!(false),
        "Mark each repository's next work item, the one pinrail items next gives an agent, on the Work items page.",
    ),
    (
        "/items/fold_closed",
        Kind::Bool,
        || json!(true),
        "Fold a done or cancelled work item's sub-items on the Work items page until it is unfolded.",
    ),
    (
        "/items/search",
        Kind::Enum(&["title", "text"]),
        || json!("text"),
        "How the Work items page searches: the titles only, or the full text of the items and their comments, ranked by how well they match.",
    ),
    (
        "/items/count_nested",
        Kind::Bool,
        || json!(false),
        "Count every work item under a parent, at any depth, in its progress on the Work items page, not only its own sub-items.",
    ),
    (
        "/items/close_parents",
        Kind::Bool,
        || json!(true),
        "Close a work item when its last open sub-item is done or cancelled and at least one of them is done, unless someone works on it or something of it waits for you.",
    ),
    (
        "/inbox/show/item_added",
        Kind::Bool,
        || json!(true),
        "Add a notification to the inbox when an agent adds a work item.",
    ),
    (
        "/inbox/show/item_commented",
        Kind::Bool,
        || json!(true),
        "Add a notification to the inbox when an agent comments on a work item.",
    ),
    (
        "/inbox/show/item_closed",
        Kind::Bool,
        || json!(true),
        "Add a notification to the inbox when an agent marks a work item done or cancels it.",
    ),
    (
        "/inbox/show/item_claimed",
        Kind::Bool,
        || json!(true),
        "Add a notification to the inbox when an agent claims a work item.",
    ),
    (
        "/inbox/show/agent_finished",
        Kind::Bool,
        || json!(true),
        "Add a notification to the inbox when an agent finishes a turn, or its turn fails.",
    ),
    (
        "/inbox/show/agent_stopped",
        Kind::Bool,
        || json!(true),
        "Add a notification to the inbox when an agent stops, or a run fails.",
    ),
    (
        "/inbox/show/agent_note",
        Kind::Bool,
        || json!(true),
        "Add a notification to the inbox when an agent sends a note.",
    ),
    (
        "/inbox/show/review_ended",
        Kind::Bool,
        || json!(true),
        "Add a notification to the inbox when an agent withdraws a review, or a review expires.",
    ),
    (
        "/inbox/muted_repos",
        Kind::TextList,
        || json!([]),
        "Add no informational notification for these repositories, with `-` for none and a project's as `project:<id>`. What waits on the person is always added.",
    ),
    (
        "/inbox/show/item_changed",
        Kind::Bool,
        || json!(false),
        "Add a notification to the inbox when an agent makes any other change to a work item.",
    ),
    (
        "/items/ordering",
        Kind::Enum(&["oldest", "newest", "updated", "status", "title"]),
        || json!("oldest"),
        "The order of the Work items page within each group, and of sub-items under their parent: oldest or newest first, recently updated first, by status, or by title.",
    ),
    (
        "/menu_bar_icon",
        Kind::Bool,
        || json!(true),
        "Show the menu bar icon, with the number of waiting reviews.",
    ),
    (
        "/sidebar/open",
        Kind::Bool,
        || json!(true),
        "Whether the sidebar is open. The app keeps it, so a new window matches the last.",
    ),
    (
        "/sidebar/sessions/grouping",
        Kind::Enum(&["project", "repository", "status", "updated", "none"]),
        || json!("repository"),
        "How the sidebar groups the sessions: by project, by repository, by status, by when they were last updated, or not at all.",
    ),
    (
        "/sidebar/sessions/ordering",
        Kind::Enum(&["status", "updated"]),
        || json!("status"),
        "How the sidebar orders the sessions: what waits first, then by status, or the most recently updated first.",
    ),
    (
        "/sidebar/sessions/show_details",
        Kind::Bool,
        || json!(false),
        "Show a second line of details under each session in the sidebar.",
    ),
    (
        "/sidebar/sessions/details",
        Kind::TextList,
        || json!(["activity", "status"]),
        "The details on a session's second line: `activity`, `status`, `repo`, `branch` and `agent`.",
    ),
    (
        "/sidebar/sessions/show_reviews",
        Kind::Bool,
        || json!(true),
        "List the reviews and questions that wait for you under their session in the sidebar.",
    ),
    (
        "/sidebar/sessions/agents",
        Kind::TextList,
        || json!([]),
        "List only these agents' sessions in the sidebar. An empty list shows every agent.",
    ),
    (
        "/sidebar/sessions/repos",
        Kind::TextList,
        || json!([]),
        "List only these repositories' sessions in the sidebar, with `-` for none, and a project's as `project:<id>`. An empty list shows every one.",
    ),
    (
        "/sidebar/sessions/states",
        Kind::TextList,
        || json!([]),
        "List only the sessions in these states in the sidebar: `working`, `quiet` and `done`. An empty list shows every state.",
    ),
    (
        "/sidebar/sessions/archived",
        Kind::Bool,
        || json!(false),
        "List the archived sessions in the sidebar too.",
    ),
    (
        "/sidebar/sessions/collapsed",
        Kind::TextList,
        || json!([]),
        "The sidebar's groups that are collapsed, each as its grouping and its key, such as `repository:acme/api`.",
    ),
    (
        "/notifications/enabled",
        Kind::Bool,
        || json!(true),
        "Announce new reviews with a system notification.",
    ),
    (
        "/notifications/paused_until",
        Kind::NullableTime,
        || Value::Null,
        "No notifications until this time. The menu bar and Settings pause them for a while.",
    ),
    (
        "/notifications/sound",
        Kind::Bool,
        || json!(true),
        "Play the system sound with each notification.",
    ),
    (
        "/notifications/muted_plugins",
        Kind::TextList,
        || json!([]),
        "Plugins whose reviews are not announced. They are still counted in the menu bar.",
    ),
    (
        "/notifications/announce/review_requested",
        Kind::Bool,
        || json!(true),
        "Raise a system notification for a new review or a new round.",
    ),
    (
        "/notifications/announce/question_asked",
        Kind::Bool,
        || json!(true),
        "Raise a system notification for a new question.",
    ),
    (
        "/notifications/announce/agent_waits",
        Kind::Bool,
        || json!(false),
        "Raise a system notification when an agent waits for a permission or an answer in its terminal.",
    ),
    (
        "/notifications/announce/agent_finished",
        Kind::Bool,
        || json!(false),
        "Raise a system notification when an agent finishes, fails or stops.",
    ),
    (
        "/notifications/announce/item_commented",
        Kind::Bool,
        || json!(false),
        "Raise a system notification when an agent comments on a work item.",
    ),
    (
        "/notifications/quiet_hours",
        Kind::NullableHours,
        || Value::Null,
        "No notifications between `from` and `to`, local time. A review that arrives then is not announced later.",
    ),
    (
        "/shortcut/global",
        Kind::Text,
        || json!("alt+shift+w"),
        "The shortcut that brings Pinrail forward from any app.",
    ),
    (
        "/shortcut/global_opens",
        Kind::Enum(&["oldest", "inbox"]),
        || json!("oldest"),
        "What the global shortcut opens: the oldest pending review, or the inbox.",
    ),
    (
        "/port",
        Kind::Port,
        || json!(4747),
        "The port of the server on 127.0.0.1. Takes effect after a restart; the CLI follows it.",
    ),
    (
        "/history/keep_days",
        Kind::NullableDays,
        || Value::Null,
        "Delete ended reviews older than this many days. `null` keeps them forever.",
    ),
    (
        "/agents/auto_update",
        Kind::Bool,
        || json!(true),
        "Update the `pinrail` skill and the hooks of every connected agent when Pinrail starts, after an update of Pinrail changed them.",
    ),
    (
        "/browser/agent_tabs",
        Kind::Bool,
        || json!(false),
        "Let agents open tabs of their own in your browser, through the Pinrail extension, to test pages without using the tabs you share.",
    ),
    (
        "/runtime/cli_control",
        Kind::Bool,
        || json!(false),
        "Let the `pinrail` command start, stop and attach to agents. Any program you run, including an agent, can then act as you.",
    ),
    (
        "/runtime/terminal/renderer",
        Kind::TextList,
        || json!(["auto"]),
        "The terminal renderers to try, in order, by id: `ghostty` or `xterm`. `auto` stands for the renderer Pinrail chose, then xterm.js.",
    ),
    (
        "/runtime/terminal/option_as_meta",
        Kind::Enum(&["off", "left", "right", "both"]),
        || json!("off"),
        "On macOS, which Option keys act as Meta in a terminal, sending Esc and the key rather than the character Option types: `off`, `left`, `right` or `both`.",
    ),
    (
        "/runtime/terminal/clipboard_write",
        Kind::Bool,
        || json!(true),
        "Lets programs in a terminal copy text to the clipboard (OSC 52), up to 1 MiB at a time. They can never read it.",
    ),
    (
        "/runtime/terminal/screen_reader",
        Kind::Bool,
        || json!(false),
        "Makes a terminal's text readable by screen readers such as VoiceOver and Orca, and announces new output.",
    ),
    (
        "/runtime/default_view",
        Kind::Enum(&["last", "summary", "terminal", "split"]),
        || json!("last"),
        "The view a session opens in: `last`, the view last used for it, else the summary; `summary`; `terminal`; or `split`, the summary above the terminal.",
    ),
    (
        "/runtime/new_run_view",
        Kind::Enum(&["summary", "terminal", "split"]),
        || json!("terminal"),
        "The view the session of an agent you just started opens in.",
    ),
    (
        "/runtime/on_quit",
        Kind::Enum(&["ask", "keep", "stop"]),
        || json!("ask"),
        "When Pinrail quits while agents, or programs in the person's terminals, run in it: ask what to do (`ask`), leave the agents and the terminals running (`keep`), or stop the agents and close the terminals (`stop`).",
    ),
    (
        "/runtime/after_restart",
        Kind::Enum(&["ask", "off"]),
        || json!("ask"),
        "After the computer restarts, offer to resume the agents it stopped (`ask`), or not (`off`).",
    ),
    (
        "/runtime/record_turns",
        Kind::Bool,
        || json!(true),
        "Keep the prompt and the reply of each turn an agent's hooks report, to show in its session's thread.",
    ),
    (
        "/updates/check",
        Kind::Bool,
        || json!(true),
        "Look for a new version of Pinrail at start and every few hours, and download it in the background. It is installed when Pinrail restarts.",
    ),
    (
        "/telemetry/usage",
        Kind::Bool,
        || json!(true),
        "Send anonymous usage data: which features are used and how often, never what you review. `DO_NOT_TRACK` or `PINRAIL_TELEMETRY`, set to any value, turns it off.",
    ),
    (
        "/telemetry/crashes",
        Kind::Bool,
        || json!(true),
        "Send a report when Pinrail crashes, with file paths and quoted text removed. `DO_NOT_TRACK` or `PINRAIL_TELEMETRY`, set to any value, turns it off.",
    ),
    (
        "/feedback/from_agents",
        Kind::Enum(&["ask", "send", "off"]),
        || json!("ask"),
        "What happens to a problem or an idea an agent reports to the Pinrail team with `pinrail feedback`: it waits for you to send it (`ask`), it is sent at once (`send`), or agents cannot report (`off`). A report can quote your project's paths or output.",
    ),
    (
        "/telemetry/notice_shown",
        Kind::NullableTime,
        || Value::Null,
        "When the notice about usage data was shown. Nothing is recorded or sent before it has been.",
    ),
    (
        "/whats_new/seen",
        Kind::NullableVersion,
        || Value::Null,
        "The release of Pinrail whose notes were last shown. A newer release with notes shows them once when it first starts.",
    ),
    (
        "/welcome/seen",
        Kind::Bool,
        || json!(false),
        "Whether the setup has been finished or skipped. While `false`, Pinrail opens on it.",
    ),
];

/// Every setting as the reference shows it: dotted key, what it holds, its
/// default as JSON, and what it does.
#[cfg(any(test, feature = "docs"))]
pub fn reference() -> Vec<(String, String, String, &'static str)> {
    LEAVES
        .iter()
        .map(|(path, kind, default, does)| {
            let key = path.trim_start_matches('/').replace('/', ".");
            (key, kind.describe(), default().to_string(), *does)
        })
        .collect()
}

#[cfg(any(test, feature = "docs"))]
impl Kind {
    /// What a value of this kind looks like, in words.
    fn describe(&self) -> String {
        match self {
            Kind::Bool => "`true` or `false`".into(),
            Kind::Enum(values) => values
                .iter()
                .map(|v| format!("`\"{v}\"`"))
                .collect::<Vec<_>>()
                .join(", "),
            Kind::Text => "a non-empty string".into(),
            Kind::NullableTime => "an RFC 3339 time, or `null`".into(),
            Kind::TextList => "a list of non-empty strings".into(),
            Kind::NullableHours => "`{\"from\": \"HH:MM\", \"to\": \"HH:MM\"}`, or `null`".into(),
            Kind::Port => "a port, 1 to 65535".into(),
            Kind::NullableDays => {
                format!("a number of days from 1 to {MAX_DAYS}, or `null`")
            }
            Kind::NullableVersion => "a version such as `\"0.3.0\"`, or `null`".into(),
            Kind::ThemeId => "a theme's id, such as `\"nord\"`".into(),
        }
    }
}

/// Every setting at its default.
fn defaults() -> Value {
    let mut out = Value::Object(Map::new());
    for (path, _, default, _) in LEAVES {
        set_at(&mut out, path, default());
    }
    set_at(&mut out, PLUGINS, Value::Object(Map::new()));
    set_at(&mut out, LINKS, Value::Object(Map::new()));
    set_at(&mut out, AGENT_ARGS, Value::Object(Map::new()));
    out
}

/// The port the file asks for, read before anything else is open; `None`
/// when there is no file or it says nothing usable.
pub fn port_in(data_dir: &Path) -> Option<u16> {
    let text = std::fs::read_to_string(data_dir.join(FILE)).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    value
        .get("port")?
        .as_u64()
        .filter(|p| (1..=65535).contains(p))
        .map(|p| p as u16)
}

#[derive(Debug)]
pub(super) struct Store {
    path: PathBuf,
    inner: Mutex<Inner>,
}

#[derive(Debug)]
struct Inner {
    /// the file's contents the app uses, unknown keys included and values
    /// it refuses left out; never the defaults
    file: Value,
    /// the file as it was read, values the app refuses included: what a
    /// write keeps, so a typo stays where the person can fix it, and a
    /// newer version's value survives an older app
    raw: Value,
    /// the file on disk does not parse: moved aside before the next write
    broken: bool,
    /// what the file looked like when we last read or wrote it
    seen: Option<(SystemTime, u64)>,
}

impl Store {
    /// Opens `settings.json` under `data_dir`, reading it if it exists. A
    /// file that is not valid JSON reads as empty, and is moved aside to
    /// `settings.json.bad` before the app next writes, so a bad edit never
    /// loses the file; a value the app would refuse reads as its default.
    pub(super) fn open(data_dir: &Path) -> Self {
        let path = data_dir.join(FILE);
        let (raw, seen) = read(&path);
        let broken = raw.is_none();
        let raw = raw.unwrap_or_else(|| Value::Object(Map::new()));
        Store {
            inner: Mutex::new(Inner {
                broken,
                file: usable(&raw, &path),
                raw,
                seen,
            }),
            path,
        }
    }

    /// Every setting: the defaults with the file's values over them.
    pub(super) fn get(&self) -> Value {
        let inner = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut out = defaults();
        merge(&mut out, &inner.file);
        out
    }

    /// One setting by JSON pointer, as it currently is.
    pub(super) fn value(&self, pointer: &str) -> Value {
        self.get().pointer(pointer).cloned().unwrap_or(Value::Null)
    }

    /// Applies a partial object: every leaf checked, unknown keys refused,
    /// the file written atomically. Returns the settings after the change
    /// and the pointers that changed.
    pub(super) fn patch(&self, patch: &Value) -> Result<(Value, Vec<String>), Error> {
        let Value::Object(_) = patch else {
            return Err(Error::invalid("", "must be a JSON object"));
        };
        let mut violations = Vec::new();
        validate(patch, "", &mut violations);
        if !violations.is_empty() {
            violations.sort_by(|a, b| a.path.cmp(&b.path));
            return Err(Error::Invalid(violations));
        }
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let before = {
            let mut v = defaults();
            merge(&mut v, &inner.file);
            v
        };
        let mut file = inner.file.clone();
        let mut raw = inner.raw.clone();
        for value in [&mut file, &mut raw] {
            merge(value, patch);
            // a plugin's links, or an agent's arguments, set to null are
            // forgotten, not kept as null
            for map in [LINKS, AGENT_ARGS] {
                if let Some(Value::Object(entries)) = value.pointer_mut(map) {
                    entries.retain(|_, v| !v.is_null());
                }
            }
        }
        if inner.broken {
            let aside = self.path.with_extension("json.bad");
            std::fs::rename(&self.path, &aside)?;
            tracing::warn!(
                "{} is not valid JSON; kept as {}",
                self.path.display(),
                aside.display()
            );
            inner.broken = false;
        }
        write(&self.path, &raw)?;
        inner.file = file;
        inner.raw = raw;
        inner.seen = stat(&self.path);
        let mut after = defaults();
        merge(&mut after, &inner.file);
        Ok((after.clone(), changed(&before, &after)))
    }

    /// Reads the file again when something else wrote it; the pointers
    /// that changed, or `None` when nothing did.
    pub(super) fn reload_if_changed(&self) -> Option<Vec<String>> {
        let mut inner = self
            .inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let now = stat(&self.path);
        if now == inner.seen {
            return None;
        }
        let (raw, seen) = read(&self.path);
        inner.seen = seen;
        // a file that does not parse, often an edit half made, changes
        // nothing: the settings stay as they were until it does
        let Some(raw) = raw else {
            inner.broken = true;
            return None;
        };
        inner.broken = false;
        let file = usable(&raw, &self.path);
        inner.raw = raw;
        let mut before = defaults();
        merge(&mut before, &inner.file);
        let mut after = defaults();
        merge(&mut after, &file);
        inner.file = file;
        let keys = changed(&before, &after);
        (!keys.is_empty()).then_some(keys)
    }
}

/// The file's settings, empty when there is no file, and `None` when
/// there is one that is not a JSON object.
fn read(path: &Path) -> (Option<Value>, Option<(SystemTime, u64)>) {
    let seen = stat(path);
    let Ok(text) = std::fs::read_to_string(path) else {
        return (Some(Value::Object(Map::new())), seen);
    };
    let file = serde_json::from_str::<Value>(&text)
        .ok()
        .filter(Value::is_object);
    (file, seen)
}

/// The file's settings as the app uses them: those it would refuse left
/// out, so they read as their defaults.
fn usable(raw: &Value, path: &Path) -> Value {
    let mut file = raw.clone();
    drop_refused(&mut file, path);
    file
}

/// A hand edit is held to what a change through the API is: a value the
/// app would refuse is left out, so it reads as its default. The file
/// keeps it, through the app's writes too. Unknown keys stay.
fn drop_refused(file: &mut Value, path: &Path) {
    let mut violations = Vec::new();
    validate(file, "", &mut violations);
    for v in violations.iter().filter(|v| v.message != "unknown setting") {
        let (parent, key) = v.path.rsplit_once('/').unwrap_or(("", &v.path));
        if let Some(Value::Object(map)) = file.pointer_mut(parent) {
            map.remove(key);
            tracing::warn!(
                "{}: {} {}; using the default",
                path.display(),
                v.path,
                v.message
            );
        }
    }
}

fn stat(path: &Path) -> Option<(SystemTime, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    Some((meta.modified().ok()?, meta.len()))
}

/// Temp file, then rename: the file is whole or untouched.
fn write(path: &Path, value: &Value) -> Result<(), Error> {
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(value).map_err(|e| Error::Internal(e.to_string()))?;
    std::fs::write(&tmp, text + "\n")?;
    std::fs::rename(&tmp, path)?;
    Ok(())
}

/// Objects merge key by key; anything else replaces.
fn merge(into: &mut Value, from: &Value) {
    match (into, from) {
        (Value::Object(a), Value::Object(b)) => {
            for (k, v) in b {
                match a.get_mut(k) {
                    Some(slot) if slot.is_object() && v.is_object() => merge(slot, v),
                    _ => {
                        a.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (into, from) => *into = from.clone(),
    }
}

fn set_at(root: &mut Value, pointer: &str, value: Value) {
    let mut cur = root;
    let parts: Vec<&str> = pointer.trim_start_matches('/').split('/').collect();
    for (i, part) in parts.iter().enumerate() {
        let map = match cur {
            Value::Object(m) => m,
            _ => unreachable!("defaults are objects"),
        };
        if i == parts.len() - 1 {
            map.insert((*part).to_string(), value);
            return;
        }
        cur = map
            .entry((*part).to_string())
            .or_insert_with(|| Value::Object(Map::new()));
    }
}

/// The leaves whose value differs, as pointers; a plugin's settings leaf
/// by leaf.
fn changed(before: &Value, after: &Value) -> Vec<String> {
    let mut out = Vec::new();
    for (path, _, _, _) in LEAVES {
        if before.pointer(path) != after.pointer(path) {
            out.push((*path).to_string());
        }
    }
    let empty = Map::new();
    let plugins = |v: &Value| {
        v.pointer(PLUGINS)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default()
    };
    let links = |v: &Value| {
        v.pointer(LINKS)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default()
    };
    let args = |v: &Value| {
        v.pointer(AGENT_ARGS)
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default()
    };
    let (a, b) = (args(before), args(after));
    for id in a.keys().chain(b.keys()) {
        let pointer = format!("{AGENT_ARGS}/{}", super::pointer_part(id));
        if a.get(id) != b.get(id) && !out.contains(&pointer) {
            out.push(pointer);
        }
    }
    let (a, b) = (links(before), links(after));
    for name in a.keys().chain(b.keys()) {
        let pointer = format!("{LINKS}/{}", super::pointer_part(name));
        if a.get(name) != b.get(name) && !out.contains(&pointer) {
            out.push(pointer);
        }
    }
    let (a, b) = (plugins(before), plugins(after));
    for name in a.keys().chain(b.keys()) {
        let (x, y) = (
            a.get(name).and_then(Value::as_object).unwrap_or(&empty),
            b.get(name).and_then(Value::as_object).unwrap_or(&empty),
        );
        for key in x.keys().chain(y.keys()) {
            let pointer = format!("{PLUGINS}/{}/{key}", super::pointer_part(name));
            if x.get(key) != y.get(key) && !out.contains(&pointer) {
                out.push(pointer);
            }
        }
    }
    out
}

/// Walks a patch: known leaves are checked, groups are entered, anything
/// else is refused.
fn validate(value: &Value, pointer: &str, out: &mut Vec<Violation>) {
    if pointer == PLUGINS {
        validate_plugins(value, out);
        return;
    }
    if pointer == LINKS {
        validate_links(value, out);
        return;
    }
    if pointer == AGENT_ARGS {
        validate_agent_args(value, out);
        return;
    }
    if let Some((_, kind, _, _)) = LEAVES.iter().find(|(p, _, _, _)| *p == pointer) {
        if let Some(message) = check(*kind, value) {
            out.push(Violation::new(pointer, message));
        }
        return;
    }
    let is_group = LEAVES
        .iter()
        .any(|(p, _, _, _)| p.starts_with(&format!("{pointer}/")));
    if !is_group {
        out.push(Violation::new(pointer, "unknown setting"));
        return;
    }
    match value {
        Value::Object(map) => {
            for (k, v) in map {
                validate(v, &format!("{pointer}/{k}"), out);
            }
        }
        _ => out.push(Violation::new(pointer, "must be a JSON object")),
    }
}

/// Plugin settings are one object per plugin, each value a scalar; what
/// the values may be is the plugin's schema, checked by the caller that
/// has the registry.
fn validate_plugins(value: &Value, out: &mut Vec<Violation>) {
    let Value::Object(plugins) = value else {
        out.push(Violation::new(PLUGINS, "must be a JSON object"));
        return;
    };
    for (name, settings) in plugins {
        let pointer = format!("{PLUGINS}/{}", super::pointer_part(name));
        let Value::Object(map) = settings else {
            out.push(Violation::new(pointer, "must be a JSON object"));
            continue;
        };
        for (key, v) in map {
            if !(v.is_boolean() || v.is_number() || v.is_string()) {
                out.push(Violation::new(
                    format!("{pointer}/{key}"),
                    "must be true or false, a number or a string",
                ));
            }
        }
    }
}

/// An agent's arguments are a line, or null to clear them: an agent
/// Pinrail knows, quotes that close, and none of the flags Pinrail sets to
/// name or resume its session. Flags that turn the agent's permission
/// checks off are the person's to give here.
fn validate_agent_args(value: &Value, out: &mut Vec<Violation>) {
    let Value::Object(agents) = value else {
        out.push(Violation::new(AGENT_ARGS, "must be a JSON object"));
        return;
    };
    for (id, line) in agents {
        let pointer = format!("{AGENT_ARGS}/{}", super::pointer_part(id));
        let Some(agent) = pinrail_runtime::connector(id) else {
            out.push(Violation::new(pointer, "is not an agent Pinrail knows"));
            continue;
        };
        let line = match line {
            Value::Null => continue,
            Value::String(line) => line,
            _ => {
                out.push(Violation::new(pointer, "must be a string, or null"));
                continue;
            }
        };
        match pinrail_runtime::split_args(line) {
            Err(why) => out.push(Violation::new(pointer, why)),
            Ok(args) => {
                if let Some(flag) = pinrail_runtime::reserved_arg(agent, &args) {
                    out.push(Violation::new(
                        pointer,
                        format!(
                            "gives {flag}, which Pinrail sets itself to name or resume the session"
                        ),
                    ));
                }
            }
        }
    }
}

/// Links are one entry per plugin, or null to forget it: the source the
/// plugin was installed from, and the web origins it may open.
fn validate_links(value: &Value, out: &mut Vec<Violation>) {
    let Value::Object(plugins) = value else {
        out.push(Violation::new(LINKS, "must be a JSON object"));
        return;
    };
    for (name, entry) in plugins {
        let pointer = format!("{LINKS}/{}", super::pointer_part(name));
        let Value::Object(map) = entry else {
            if !entry.is_null() {
                out.push(Violation::new(pointer, "must be a JSON object, or null"));
            }
            continue;
        };
        if let Some(key) = map
            .keys()
            .find(|k| !["source", "origins"].contains(&k.as_str()))
        {
            out.push(Violation::new(
                format!("{pointer}/{key}"),
                "unknown setting",
            ));
        }
        if !map
            .get("source")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
        {
            out.push(Violation::new(
                format!("{pointer}/source"),
                "must be a non-empty string",
            ));
        }
        match map.get("origins").and_then(Value::as_array) {
            Some(origins)
                if origins
                    .iter()
                    .all(|o| o.as_str().is_some_and(is_web_origin)) => {}
            _ => out.push(Violation::new(
                format!("{pointer}/origins"),
                "must be a list of origins such as https://github.com",
            )),
        }
    }
}

/// `http://` or `https://`, then a host and an optional port, in lowercase,
/// with no path: the form a browser gives as a URL's origin.
fn is_web_origin(text: &str) -> bool {
    let Some(host) = text
        .strip_prefix("https://")
        .or_else(|| text.strip_prefix("http://"))
    else {
        return false;
    };
    !host.is_empty()
        && text == text.to_ascii_lowercase()
        && host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-.:[]".contains(&b))
}

fn check(kind: Kind, value: &Value) -> Option<String> {
    let wrong = |what: &str| Some(format!("must be {what}"));
    match kind {
        Kind::Bool => value
            .is_boolean()
            .then_some(())
            .map_or(wrong("true or false"), |_| None),
        Kind::Enum(options) => match value.as_str() {
            Some(s) if options.contains(&s) => None,
            _ => wrong(&format!("one of {}", options.join(", "))),
        },
        Kind::ThemeId => match value.as_str() {
            Some(s) if crate::themes::valid_id(s) => None,
            _ => wrong("a theme's id: lowercase letters, digits and hyphens"),
        },
        Kind::Text => match value.as_str() {
            Some(s) if !s.trim().is_empty() => None,
            _ => wrong("a non-empty string"),
        },
        Kind::NullableTime => match value {
            Value::Null => None,
            Value::String(s) if chrono::DateTime::parse_from_rfc3339(s).is_ok() => None,
            _ => wrong("an RFC 3339 timestamp, or null"),
        },
        Kind::TextList => match value.as_array() {
            Some(items)
                if items
                    .iter()
                    .all(|i| i.as_str().is_some_and(|s| !s.trim().is_empty())) =>
            {
                None
            }
            _ => wrong("a list of names"),
        },
        Kind::NullableHours => match value {
            Value::Null => None,
            Value::Object(map)
                if map.len() == 2
                    && ["from", "to"]
                        .iter()
                        .all(|k| map.get(*k).and_then(Value::as_str).is_some_and(is_clock)) =>
            {
                None
            }
            _ => wrong("{\"from\": \"HH:MM\", \"to\": \"HH:MM\"}, or null"),
        },
        Kind::Port => match value.as_u64() {
            Some(p) if (1..=65535).contains(&p) => None,
            _ => wrong("a port between 1 and 65535"),
        },
        Kind::NullableDays => match value {
            Value::Null => None,
            Value::Number(n) if n.as_u64().is_some_and(|d| (1..=MAX_DAYS).contains(&d)) => None,
            _ => wrong("a number of days, or null"),
        },
        Kind::NullableVersion => match value {
            Value::Null => None,
            Value::String(s) if is_version(s) => None,
            _ => wrong("a version such as 0.3.0, or null"),
        },
    }
}

/// Three dot-separated numbers, as `0.3.0`.
fn is_version(text: &str) -> bool {
    let parts: Vec<&str> = text.split('.').collect();
    parts.len() == 3
        && parts
            .iter()
            .all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
}

fn is_clock(s: &str) -> bool {
    let Some((h, m)) = s.split_once(':') else {
        return false;
    };
    matches!((h.parse::<u8>(), m.parse::<u8>()), (Ok(h), Ok(m)) if h < 24 && m < 60 && h.to_string().len() <= 2 && m.to_string().len() <= 2)
        && h.len() == 2
        && m.len() == 2
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path());
        (dir, store)
    }

    #[test]
    fn defaults_cover_every_leaf() {
        let d = defaults();
        for (path, _, _, _) in LEAVES {
            assert!(d.pointer(path).is_some(), "{path}");
        }
        assert_eq!(d["port"], 4747);
        assert_eq!(d["appearance"]["theme"], "system");
    }

    #[test]
    fn a_patch_is_merged_written_and_reported() {
        let (dir, store) = store();
        let (after, keys) = store
            .patch(&json!({"appearance": {"theme": "light"}, "notifications": {"sound": false}}))
            .unwrap();
        assert_eq!(after["appearance"]["theme"], "light");
        assert_eq!(
            after["appearance"]["text_size"], "default",
            "the sibling keeps its default"
        );
        assert_eq!(after["notifications"]["sound"], false);
        assert_eq!(keys, vec!["/appearance/theme", "/notifications/sound"]);
        let on_disk: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(FILE)).unwrap()).unwrap();
        assert_eq!(
            on_disk,
            json!({"appearance": {"theme": "light"}, "notifications": {"sound": false}}),
            "only what was set is written"
        );
        assert!(!dir.path().join("settings.json.tmp").exists());
    }

    #[test]
    fn bad_values_and_unknown_keys_are_refused_with_paths() {
        let (_dir, store) = store();
        let err = store
            .patch(&json!({"appearance": {"theme": "sepia"}, "port": 70000, "nope": 1, "notifications": {"quiet_hours": {"from": "9:00", "to": "17:00"}}}))
            .unwrap_err();
        let Error::Invalid(v) = err else {
            panic!("{err:?}")
        };
        let paths: Vec<&str> = v.iter().map(|x| x.path.as_str()).collect();
        assert_eq!(
            paths,
            vec![
                "/appearance/theme",
                "/nope",
                "/notifications/quiet_hours",
                "/port"
            ]
        );
        assert_eq!(v[0].message, "must be one of system, dark, light");
        assert_eq!(v[1].message, "unknown setting");
        assert!(store.get()["port"] == 4747, "nothing was applied");
    }

    #[test]
    fn links_are_web_origins_per_plugin_and_null_removes_them() {
        let (_dir, store) = store();
        let (_, keys) = store
            .patch(&json!({"links": {"review": {"source": "github.com/acme/review", "origins": ["https://github.com", "http://localhost:8080"]}}}))
            .unwrap();
        assert_eq!(keys, vec!["/links/review"]);
        assert_eq!(
            store.get()["links"]["review"]["origins"],
            json!(["https://github.com", "http://localhost:8080"])
        );

        let entry =
            |origins: Value| json!({"links": {"review": {"source": "s", "origins": origins}}});
        for bad in [
            entry(json!(["https://github.com/acme"])),
            entry(json!(["javascript:alert(1)"])),
            entry(json!(["github.com"])),
            entry(json!(["mailto:someone@example.com"])),
            entry(json!("https://github.com")),
            json!({"links": {"review": {"origins": ["https://github.com"]}}}),
            json!({"links": {"review": {"source": "s", "origins": [], "extra": 1}}}),
            json!({"links": []}),
        ] {
            let err = store.patch(&bad).unwrap_err();
            let Error::Invalid(v) = err else {
                panic!("{err:?}")
            };
            assert!(v[0].path.starts_with("/links"), "{bad}: {v:?}");
        }

        let (_, keys) = store.patch(&json!({"links": {"review": null}})).unwrap();
        assert_eq!(keys, vec!["/links/review"]);
        assert_eq!(store.get()["links"], json!({}));
    }

    #[test]
    fn nullable_and_shaped_values() {
        let (_dir, store) = store();
        let ok = json!({"notifications": {"paused_until": "2026-09-14T10:00:00Z", "quiet_hours": {"from": "22:00", "to": "07:30"}, "muted_plugins": ["hello"]}, "history": {"keep_days": 30}});
        store.patch(&ok).unwrap();
        store.patch(&json!({"notifications": {"paused_until": null, "quiet_hours": null}, "history": {"keep_days": null}})).unwrap();
        assert!(store.get()["notifications"]["paused_until"].is_null());
        assert!(
            store
                .patch(&json!({"notifications": {"paused_until": "yesterday"}}))
                .is_err()
        );
        assert!(store.patch(&json!({"history": {"keep_days": 0}})).is_err());
        // beyond what the sweep can subtract from today
        assert!(
            store
                .patch(&json!({"history": {"keep_days": 100_000_000}}))
                .is_err()
        );
        assert!(
            store
                .patch(&json!({"history": {"keep_days": 36_500}}))
                .is_ok()
        );
        assert!(
            store
                .patch(&json!({"notifications": {"muted_plugins": [""]}}))
                .is_err()
        );
        assert!(
            store.patch(&json!({"notifications": "off"})).is_err(),
            "a group must be an object"
        );
    }

    #[test]
    fn unknown_keys_in_the_file_survive_a_patch() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(FILE),
            r#"{"future": {"thing": 1}, "port": 5000}"#,
        )
        .unwrap();
        let store = Store::open(dir.path());
        assert_eq!(store.get()["port"], 5000);
        assert_eq!(store.get()["future"]["thing"], 1);
        store.patch(&json!({"autostart": true})).unwrap();
        let on_disk: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(FILE)).unwrap()).unwrap();
        assert_eq!(on_disk["future"]["thing"], 1);
        assert_eq!(on_disk["port"], 5000);
        assert_eq!(on_disk["autostart"], true);
    }

    #[test]
    fn an_outside_edit_is_noticed_with_its_keys() {
        let (dir, store) = store();
        store.patch(&json!({"autostart": true})).unwrap();
        assert!(
            store.reload_if_changed().is_none(),
            "our own write is not a change"
        );
        // a different mtime is not guaranteed within the same second; the
        // length changes here, which is enough
        std::fs::write(
            dir.path().join(FILE),
            r#"{"autostart": false, "appearance": {"theme": "dark"}}"#,
        )
        .unwrap();
        let keys = store.reload_if_changed().unwrap();
        assert_eq!(keys, vec!["/appearance/theme", "/autostart"]);
        assert_eq!(store.get()["appearance"]["theme"], "dark");
        assert!(store.reload_if_changed().is_none());
    }

    #[test]
    fn a_broken_file_is_treated_as_empty_and_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE), "{ not json").unwrap();
        let store = Store::open(dir.path());
        assert_eq!(store.get()["port"], 4747);
        assert_eq!(
            std::fs::read_to_string(dir.path().join(FILE)).unwrap(),
            "{ not json"
        );
    }

    #[test]
    fn the_port_is_readable_before_anything_opens() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(port_in(dir.path()), None);
        std::fs::write(dir.path().join(FILE), r#"{"port": 4800}"#).unwrap();
        assert_eq!(port_in(dir.path()), Some(4800));
        std::fs::write(dir.path().join(FILE), r#"{"port": 0}"#).unwrap();
        assert_eq!(port_in(dir.path()), None);
    }

    #[test]
    fn a_value_the_app_refuses_stays_in_the_file_through_a_write() {
        // a typo of the person's, and a value a newer Pinrail knows
        let dir = tempfile::tempdir().unwrap();
        let text = r#"{"history": {"keep_days": 0}, "inbox": {"layout": "board"}}"#;
        std::fs::write(dir.path().join(FILE), text).unwrap();
        let store = Store::open(dir.path());
        assert_eq!(store.value("/inbox/layout"), defaults()["inbox"]["layout"]);
        store
            .patch(&json!({"appearance": {"theme": "dark"}}))
            .unwrap();
        let written: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(FILE)).unwrap()).unwrap();
        assert_eq!(written["history"]["keep_days"], 0);
        assert_eq!(written["inbox"]["layout"], "board");
        assert_eq!(written["appearance"]["theme"], "dark");
        // and they still read as their defaults
        assert_eq!(store.value("/inbox/layout"), defaults()["inbox"]["layout"]);
        assert_eq!(store.value("/appearance/theme"), "dark");
    }

    #[test]
    fn a_hand_edited_value_the_app_would_refuse_reads_as_its_default() {
        // A person edits the file by hand; the sweep deletes the history it
        // is told to at start, so 0 ("keep for ever"?) must not reach it
        let dir = tempfile::tempdir().unwrap();
        let text = r#"{"history": {"keep_days": 0}, "port": "4800", "notifications": false, "appearance": {"theme": "light"}}"#;
        std::fs::write(dir.path().join(FILE), text).unwrap();
        let store = Store::open(dir.path());
        let d = defaults();
        assert_eq!(store.value("/history/keep_days"), d["history"]["keep_days"]);
        assert_eq!(store.value("/port"), d["port"]);
        assert_eq!(
            store.value("/notifications/sound"),
            d["notifications"]["sound"]
        );
        assert_eq!(
            store.value("/appearance/theme"),
            "light",
            "a good value next to them stays"
        );
        assert_eq!(
            std::fs::read_to_string(dir.path().join(FILE)).unwrap(),
            text,
            "the file is left as the person wrote it"
        );

        // the same when the file changes under a running app
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(dir.path().join(FILE), r#"{"history": {"keep_days": -3}}"#).unwrap();
        store.reload_if_changed();
        assert_eq!(store.value("/history/keep_days"), d["history"]["keep_days"]);
    }

    #[test]
    fn a_file_that_does_not_parse_is_kept_when_the_app_next_writes() {
        let dir = tempfile::tempdir().unwrap();
        let broken = "{\"appearance\": {\"theme\": \"light\"},, \"port\": 4800}";
        std::fs::write(dir.path().join(FILE), broken).unwrap();
        let store = Store::open(dir.path());
        assert_eq!(
            store.value("/appearance/theme"),
            "system",
            "unreadable, so the defaults"
        );

        // the app writes a change of its own: the person's text must survive
        store.patch(&json!({"sidebar": {"open": false}})).unwrap();
        let kept = dir.path().join(format!("{FILE}.bad"));
        assert_eq!(
            std::fs::read_to_string(&kept).ok().as_deref(),
            Some(broken),
            "the broken file is kept beside"
        );
        let on_disk: Value =
            serde_json::from_str(&std::fs::read_to_string(dir.path().join(FILE)).unwrap()).unwrap();
        assert_eq!(on_disk, json!({"sidebar": {"open": false}}));
    }

    #[test]
    fn a_half_finished_edit_under_a_running_app_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(
            dir.path().join(FILE),
            r#"{"appearance": {"theme": "light"}}"#,
        )
        .unwrap();
        let store = Store::open(dir.path());
        std::thread::sleep(std::time::Duration::from_millis(20));
        std::fs::write(dir.path().join(FILE), r#"{"appearance": {"theme": "li"#).unwrap();
        assert_eq!(
            store.reload_if_changed(),
            None,
            "nothing changed that the app can read"
        );
        assert_eq!(store.value("/appearance/theme"), "light");
    }
}
