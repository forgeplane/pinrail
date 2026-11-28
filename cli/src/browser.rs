//! `pinrail browser`: what an agent reads of the browser tabs the person
//! shared with its session, through the Pinrail extension: the console and
//! the network, from what the app holds of a tab.

use std::time::{Duration, Instant};

use anyhow::Result;
use clap::{Args, Subcommand};
use serde_json::Value;

use crate::Output;
use crate::api::Client;
use pinrail_runtime::detect as agent;

#[derive(Args, Debug)]
pub struct BrowserArgs {
    /// The tab to read, by its id from `pinrail browser tabs`, when several
    /// are shared with the session. The default is the tab shared last
    #[arg(long, global = true, value_name = "ID")]
    tab: Option<String>,
    #[command(subcommand)]
    command: BrowserCommand,
}

#[derive(Subcommand, Debug)]
enum BrowserCommand {
    /// List the tabs shared with this session
    Tabs,
    /// Print the console messages and uncaught errors of the shared tab
    ///
    /// The messages are printed oldest first: the last 50, or the first 50
    /// after --since. The output ends with the cursor for the next call,
    /// so that a later call prints only what is new:
    ///
    ///     pinrail browser console --level error,warn
    ///     pinrail browser console --since c_1042
    ///     pinrail browser console --wait-for "server ready" --timeout 30
    ///
    /// With --wait-for, the command waits until a message contains the
    /// text, and exits with 4 when --timeout runs out.
    #[command(verbatim_doc_comment)]
    Console {
        /// Only the messages of these levels, separated by commas: error,
        /// warn, info, log and debug
        #[arg(long, value_delimiter = ',')]
        level: Vec<String>,
        /// Only the messages after this cursor, which an earlier call printed
        #[arg(long, value_name = "CURSOR")]
        since: Option<String>,
        /// How many messages to print, at most 500
        #[arg(long, default_value_t = 50)]
        limit: usize,
        /// Only the messages that contain this text, whatever its case
        #[arg(long, value_name = "TEXT")]
        grep: Option<String>,
        /// Wait until a message contains this text, then print it
        #[arg(long, value_name = "TEXT", conflicts_with_all = ["grep", "level"])]
        wait_for: Option<String>,
        /// With --wait-for, how many seconds to wait
        #[arg(long, default_value_t = 30, requires = "wait_for")]
        timeout: u64,
    },
    /// List the network requests of the shared tab, one per line
    ///
    /// Each line has the request's id, method, address, status, type, size
    /// and duration. The requests are printed in the order they last
    /// changed, and the output ends with the cursor for the next call:
    ///
    ///     pinrail browser network --failed
    ///     pinrail browser network --grep /api/ --method POST
    #[command(verbatim_doc_comment)]
    Network {
        /// Only the requests that failed or were answered with 400 or more
        #[arg(long)]
        failed: bool,
        /// Only the requests whose address contains this text
        #[arg(long, value_name = "TEXT")]
        grep: Option<String>,
        /// Only the requests of this method, such as POST
        #[arg(long)]
        method: Option<String>,
        /// Only the requests that started or changed after this cursor
        #[arg(long, value_name = "CURSOR")]
        since: Option<String>,
        /// How many requests to print, at most 500
        #[arg(long, default_value_t = 50)]
        limit: usize,
    },
    /// Print one network request in full
    Request {
        /// The request's id from `pinrail browser network`, such as r_12
        id: String,
        /// Also print the request and response headers. The values of
        /// cookies and credentials are hidden unless the person shows them
        #[arg(long)]
        headers: bool,
    },
}

/// How long a read of what the app holds may take, and a read that waits
/// for a console message.
const READ_WITHIN: Duration = Duration::from_secs(15);
const WAIT_WITHIN: Duration = Duration::from_secs(Client::POLL_SECS + 5);

/// The agent's session, and how the commands reach its tabs.
struct Session<'a> {
    client: &'a Client,
    agent: String,
    id: String,
    tab: Option<String>,
}

impl Session<'_> {
    fn query(&self, mut query: Vec<(&'static str, String)>) -> Vec<(&'static str, String)> {
        if let Some(tab) = &self.tab {
            query.push(("tab", tab.clone()));
        }
        query
    }

    fn get(
        &self,
        rest: &str,
        query: Vec<(&'static str, String)>,
        within: Duration,
    ) -> Result<Value> {
        self.client
            .browser_get(&self.agent, &self.id, rest, &self.query(query), within)
    }
}

pub fn run(client: &Client, args: BrowserArgs, output: Output) -> Result<u8> {
    let Some(id) = agent::session() else {
        anyhow::bail!(
            "pinrail browser needs an agent session, and none was found: run it from \
             an agent that sets its session id, such as CLAUDE_CODE_SESSION_ID"
        );
    };
    let session = Session {
        client,
        agent: agent::detect().unwrap_or_else(|| "pinrail-cli".to_string()),
        id,
        tab: args.tab,
    };
    match args.command {
        BrowserCommand::Tabs => {
            output.data(&session.get("tabs", vec![], READ_WITHIN)?, tabs);
        }
        BrowserCommand::Console {
            wait_for: Some(text),
            since,
            timeout,
            ..
        } => return wait_for(&session, &text, since, timeout, output),
        BrowserCommand::Console {
            level,
            since,
            limit,
            grep,
            ..
        } => {
            let mut query = vec![("limit", limit.to_string())];
            if !level.is_empty() {
                query.push(("level", level.join(",")));
            }
            query.extend(since.map(|since| ("after", since)));
            query.extend(grep.map(|grep| ("grep", grep)));
            output.data(&session.get("console", query, READ_WITHIN)?, console);
        }
        BrowserCommand::Network {
            failed,
            grep,
            method,
            since,
            limit,
        } => {
            let mut query = vec![("limit", limit.to_string())];
            if failed {
                query.push(("failed", "true".to_string()));
            }
            query.extend(grep.map(|grep| ("url", grep)));
            query.extend(method.map(|method| ("method", method)));
            query.extend(since.map(|since| ("after", since)));
            output.data(&session.get("network", query, READ_WITHIN)?, network);
        }
        BrowserCommand::Request { id, headers } => {
            let path = format!("network/{}", crate::api::segment(&id));
            let mut request = session.get(&path, vec![], READ_WITHIN)?;
            if !headers {
                for key in ["request_headers", "response_headers"] {
                    request.as_object_mut().map(|fields| fields.remove(key));
                }
            }
            output.data(&request, self::request);
        }
    }
    Ok(0)
}

/// Waits until a console message after the cursor contains `text`, asking
/// the app again each time its own wait ends, for `timeout` seconds.
fn wait_for(
    session: &Session,
    text: &str,
    since: Option<String>,
    timeout: u64,
    output: Output,
) -> Result<u8> {
    let until = Instant::now() + Duration::from_secs(timeout);
    let mut after = since;
    loop {
        // whole seconds, rounded up, so the last second is one request
        let left = until.saturating_duration_since(Instant::now());
        let seconds = left.as_secs() + u64::from(left.subsec_nanos() > 0);
        let mut query = vec![
            ("wait_for", text.to_string()),
            ("timeout", seconds.min(Client::POLL_SECS).to_string()),
        ];
        query.extend(after.clone().map(|after| ("after", after)));
        let waited = session.get("console", query, WAIT_WITHIN)?;
        if waited["matched"] == true {
            output.data(&waited, console);
            return Ok(0);
        }
        after = waited["cursor"].as_str().map(str::to_string);
        if Instant::now() >= until {
            eprintln!("pinrail: no console message contained {text:?} within {timeout} seconds");
            output.data(&waited, console);
            return Ok(crate::EXIT_TIMEOUT);
        }
    }
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

/// The origin of an address, such as `http://localhost:5173`.
fn origin(url: &str) -> Option<&str> {
    let after = url.find("://")? + 3;
    let end = url[after..].find('/').map_or(url.len(), |at| after + at);
    Some(&url[..end])
}

/// Text with the addresses on the page's own origin shortened to their
/// paths.
fn shorten(text: &str, tab: &Value) -> String {
    match origin(self::text(&tab["url"])) {
        Some(origin) => text.replace(&format!("{origin}/"), "/"),
        None => text.to_string(),
    }
}

/// The page a listing is of: its title and its address.
fn page(tab: &Value) -> String {
    match text(&tab["title"]) {
        "" => text(&tab["url"]).to_string(),
        title => format!("{title} ({})", text(&tab["url"])),
    }
}

fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

/// What a listing left out, said above it.
fn left_out(listed: &Value, what: &str, kept: &str) -> String {
    let mut notes = String::new();
    if let Some(earlier) = listed["earlier"].as_u64().filter(|n| *n > 0) {
        notes.push_str(&format!(
            "{earlier} earlier {what} are not shown; --limit prints more.\n"
        ));
    }
    if let Some(dropped) = listed["dropped"].as_u64().filter(|n| *n > 0) {
        notes.push_str(&format!(
            "{dropped} older {what} were dropped: Pinrail keeps the last {kept} of a tab.\n"
        ));
    }
    notes
}

fn tabs(answer: &Value) -> String {
    let Some(tabs) = answer["tabs"].as_array().filter(|tabs| !tabs.is_empty()) else {
        return "No tab is shared with this session. Ask the person to share one from the \
                Pinrail side panel in their browser.\n"
            .to_string();
    };
    let mut out = format!(
        "{} shared with this session:\n",
        plural(tabs.len(), "tab is", "tabs are")
    );
    for tab in tabs {
        let state = if tab["state"] == "paused" {
            "paused: the tab moved to another site"
        } else if tab["connected"] == false {
            "the browser is not connected"
        } else if tab["actions"] == true {
            "actions allowed"
        } else {
            "read only"
        };
        out.push_str(&format!(
            "- {}  {}  {}  ({state})\n",
            text(&tab["id"]),
            text(&tab["title"]),
            text(&tab["url"]),
        ));
    }
    out
}

/// Where a console entry came from, as `file:line:column`.
fn location(entry: &Value) -> Option<String> {
    let url = entry["url"].as_str()?;
    Some(match (entry["line"].as_u64(), entry["column"].as_u64()) {
        (Some(line), Some(column)) => format!("{url}:{line}:{column}"),
        (Some(line), None) => format!("{url}:{line}"),
        _ => url.to_string(),
    })
}

/// How many frames of a stack trace a listing prints.
const STACK_SHOWN: usize = 5;

/// The console entries, one per line, with repeats counted.
fn console_lines(entries: &[Value], tab: &Value) -> String {
    let mut out = String::new();
    let mut at = 0;
    while at < entries.len() {
        let entry = &entries[at];
        let same = |other: &Value| {
            ["kind", "level", "text", "url", "line", "column"]
                .iter()
                .all(|key| other[key] == entry[key])
        };
        let repeats = entries[at..].iter().take_while(|e| same(e)).count();
        at += repeats;
        let message = shorten(text(&entry["text"]), tab);
        if matches!(text(&entry["kind"]), "navigation" | "load") {
            out.push_str(&format!("-- {message} --\n"));
            continue;
        }
        let mut lines = message.lines();
        let times = if repeats > 1 {
            format!(" ×{repeats}")
        } else {
            String::new()
        };
        out.push_str(&format!(
            "- {}{times}  {}",
            text(&entry["level"]),
            lines.next().unwrap_or_default()
        ));
        if entry["cut"] == true {
            out.push_str(" … (cut at 8 KB)");
        }
        if let Some(location) = location(entry) {
            out.push_str(&format!("  ({})", shorten(&location, tab)));
        }
        out.push('\n');
        for line in lines {
            out.push_str(&format!("    {line}\n"));
        }
        let frames = entry["stack"].as_array().map(Vec::as_slice).unwrap_or(&[]);
        for frame in frames.iter().take(STACK_SHOWN) {
            let function = match text(&frame["function"]) {
                "" => "(anonymous)",
                function => function,
            };
            let place = location(frame).unwrap_or_default();
            out.push_str(&format!("    at {function} ({})\n", shorten(&place, tab)));
        }
        if frames.len() > STACK_SHOWN {
            out.push_str(&format!(
                "    … {} more frames; --json has them all\n",
                frames.len() - STACK_SHOWN
            ));
        }
    }
    out
}

fn console(listed: &Value) -> String {
    let entries = listed["entries"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let tab = &listed["tab"];
    let mut out = match listed.get("matched") {
        Some(Value::Bool(true)) => format!("A console message of {} matched:\n", page(tab)),
        Some(_) => format!("No console message of {} matched.\n", page(tab)),
        None if entries.is_empty() => format!("No console messages from {}.\n", page(tab)),
        None => format!(
            "{} from {}:\n",
            plural(entries.len(), "console message", "console messages"),
            page(tab)
        ),
    };
    out.push_str(&left_out(listed, "messages", "2,000"));
    out.push_str(&console_lines(entries, tab));
    if listed["more"] == true {
        out.push_str("More messages follow.\n");
    }
    out.push_str(&format!(
        "Next: pinrail browser console --since {}\n",
        text(&listed["cursor"])
    ));
    out
}

/// A size in bytes, as `512 B`, `2.0 kB` or `1.3 MB`.
fn size(bytes: u64) -> String {
    match bytes {
        0..1_000 => format!("{bytes} B"),
        1_000..1_000_000 => format!("{:.1} kB", bytes as f64 / 1_000.0),
        _ => format!("{:.1} MB", bytes as f64 / 1_000_000.0),
    }
}

/// How a request was answered: its status, why it failed, or that it has
/// not been answered yet.
fn outcome(request: &Value) -> String {
    match (request["status"].as_u64(), request["failed"].as_str()) {
        // answered, and then cut short
        (Some(status), Some(failed)) => format!("{status} ({failed})"),
        (Some(status), None) => status.to_string(),
        (None, Some(failed)) => format!("failed: {failed}"),
        (None, None) => "pending".to_string(),
    }
}

fn network(listed: &Value) -> String {
    let requests = listed["requests"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let tab = &listed["tab"];
    let count = requests
        .iter()
        .filter(|r| r.get("marker").is_none())
        .count();
    let mut out = if count == 0 {
        format!("No requests from {}.\n", page(tab))
    } else {
        format!(
            "{} from {}:\n",
            plural(count, "request", "requests"),
            page(tab)
        )
    };
    out.push_str(&left_out(listed, "requests", "1,000"));
    for request in requests {
        if let Some(marker) = request["marker"].as_str() {
            match marker {
                "navigation" => out.push_str(&format!(
                    "-- Navigated to {} --\n",
                    shorten(text(&request["url"]), tab)
                )),
                _ => out.push_str("-- The page finished loading --\n"),
            }
            continue;
        }
        let mut line = format!(
            "- {}  {}  {}  {}  {}",
            text(&request["id"]),
            text(&request["method"]),
            shorten(text(&request["url"]), tab),
            outcome(request),
            text(&request["type"]),
        );
        if let Some(bytes) = request["size"].as_u64() {
            line.push_str(&format!("  {}", size(bytes)));
        }
        if let Some(ms) = request["duration_ms"].as_u64() {
            line.push_str(&format!("  {ms} ms"));
        }
        out.push_str(&line);
        out.push('\n');
    }
    if listed["more"] == true {
        out.push_str("More requests follow.\n");
    }
    out.push_str(&format!(
        "Next: pinrail browser network --since {}\n",
        text(&listed["cursor"])
    ));
    out
}

fn headers(title: &str, headers: &Value) -> String {
    let Some(headers) = headers.as_object() else {
        return String::new();
    };
    let mut out = format!("\n{title}:\n");
    for (name, value) in headers {
        out.push_str(&format!("  {name}: {}\n", text(value)));
    }
    out
}

fn request(request: &Value) -> String {
    let mut out = format!(
        "{}  {} {}\n",
        text(&request["id"]),
        text(&request["method"]),
        text(&request["url"])
    );
    let status = match text(&request["status_text"]) {
        "" => outcome(request),
        said => format!("{} {said}", outcome(request)),
    };
    out.push_str(&format!("Status: {status}\n"));
    let mut facts = Vec::new();
    for (label, key) in [
        ("Type", "type"),
        ("Content type", "mime"),
        ("Protocol", "protocol"),
    ] {
        if let Some(value) = request[key].as_str().filter(|v| !v.is_empty()) {
            facts.push(format!("{label}: {value}"));
        }
    }
    if let Some(bytes) = request["size"].as_u64() {
        facts.push(format!("Size: {}", size(bytes)));
    }
    if let Some(ms) = request["duration_ms"].as_u64() {
        facts.push(format!("Duration: {ms} ms"));
    }
    if request["from_cache"] == true {
        facts.push("From the browser's cache".to_string());
    }
    for fact in facts {
        out.push_str(&fact);
        out.push('\n');
    }
    for redirect in request["redirects"].as_array().into_iter().flatten() {
        out.push_str(&format!(
            "Redirected from: {} ({})\n",
            text(&redirect["url"]),
            redirect["status"]
        ));
    }
    out.push_str(&headers("Request headers", &request["request_headers"]));
    out.push_str(&headers("Response headers", &request["response_headers"]));
    out
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn repeated_console_messages_are_printed_once_with_a_count() {
        let tab = json!({ "url": "http://localhost:5173/settings", "title": "Settings" });
        let entry = |level: &str, text: &str| {
            json!({ "kind": "console", "level": level, "text": text,
                    "url": "http://localhost:5173/src/form.ts", "line": 40, "column": 9 })
        };
        let entries = [
            entry("warn", "saving"),
            entry("warn", "saving"),
            entry("warn", "saving"),
            entry(
                "error",
                "save failed for http://localhost:5173/api/save\nretrying",
            ),
            json!({ "kind": "navigation", "level": "info", "text": "Navigated to http://localhost:5173/done" }),
        ];
        assert_eq!(
            console_lines(&entries, &tab),
            "- warn ×3  saving  (/src/form.ts:40:9)\n\
             - error  save failed for /api/save  (/src/form.ts:40:9)\n\
             \x20   retrying\n\
             -- Navigated to /done --\n"
        );
    }

    #[test]
    fn a_stack_trace_is_shortened_to_five_frames() {
        let frames: Vec<Value> = (1..=8)
            .map(|n| json!({ "function": format!("f{n}"), "url": "http://x.test/a.js", "line": n }))
            .collect();
        let entry =
            json!({ "kind": "exception", "level": "error", "text": "boom", "stack": frames });
        let printed = console_lines(&[entry], &json!({ "url": "http://localhost/" }));
        assert!(
            printed.contains("    at f5 (http://x.test/a.js:5)\n"),
            "{printed}"
        );
        assert!(!printed.contains("f6"), "{printed}");
        assert!(printed.contains("… 3 more frames"), "{printed}");
    }
}
