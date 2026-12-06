//! `pinrail sessions`: the agents' sessions that Pinrail knows about,
//! whether Pinrail started them or not, latest first; and `pinrail session`,
//! one of them.

use std::time::{Duration, Instant};

use anyhow::{Result, bail};
use clap::{Args, Subcommand};
use serde_json::Value;

use crate::Output;
use crate::api::{Client, segment};

#[derive(Args, Debug)]
pub struct SessionsArgs {
    /// Only the sessions of this agent, such as claude-code or codex
    #[arg(long)]
    agent: Option<String>,
    /// Only the sessions in this repository, such as forgeplane/pinrail
    #[arg(long)]
    repo: Option<String>,
    /// Words that must each be in the session's name, title or id, or in
    /// the title of one of its reviews
    #[arg(long, value_name = "WORDS")]
    search: Option<String>,
    /// Only the sessions in these states: needs_you, finished, working,
    /// idle, stopped or unknown, separated by commas
    #[arg(long)]
    state: Option<String>,
    /// How many sessions to list, at most
    #[arg(long, default_value_t = 20)]
    limit: u32,
}

pub fn sessions(client: &Client, args: SessionsArgs, output: Output) -> Result<u8> {
    let mut query: Vec<(&str, String)> = vec![("limit", args.limit.to_string())];
    for (key, value) in [
        ("agent", args.agent),
        ("repo", args.repo),
        ("q", args.search),
        ("attention", args.state),
    ] {
        if let Some(value) = value {
            query.push((key, value));
        }
    }
    let listed = client.get("/api/v1/sessions", &query)?;
    output.data(&listed, sessions_md);
    Ok(0)
}

fn sessions_md(listed: &Value) -> String {
    let rows = listed["sessions"].as_array().cloned().unwrap_or_default();
    if rows.is_empty() {
        return "No sessions.\n".to_string();
    }
    let mut md: String = rows.iter().map(session_line).collect();
    let total = listed["total"].as_u64().unwrap_or(0);
    if total > rows.len() as u64 {
        md.push_str(&format!(
            "\n{} of {total} sessions; --limit lists more.\n",
            rows.len()
        ));
    }
    md
}

/// A session: its name, agent, state, where it works, what it said last,
/// and what waits on the person.
fn session_line(session: &Value) -> String {
    let mut parts = vec![format!(
        "{} ({})",
        name(session),
        session["id"].as_str().unwrap_or_default()
    )];
    parts.extend(standing(session));
    let waiting = session["waiting"]["questions"].as_u64().unwrap_or(0)
        + session["waiting"]["reviews"].as_u64().unwrap_or(0);
    if waiting > 0 {
        parts.push(format!("{waiting} waiting on the person"));
    }
    let mut line = format!("- {}\n", parts.join(" · "));
    if let Some(status) = session["status"]["text"].as_str() {
        line.push_str(&format!("  {status}\n"));
    }
    line
}

/// The name the person gave the session, else the one Pinrail made up.
fn name(session: &Value) -> &str {
    session["name"]
        .as_str()
        .or(session["generated_name"].as_str())
        .unwrap_or("Unnamed")
}

/// The session's agent, its state, and its repository or else its folder.
fn standing(session: &Value) -> Vec<String> {
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let mut parts = vec![
        text(&session["agent"]),
        text(&session["attention"]).replace('_', " "),
    ];
    if let Some(place) = session["repo"].as_str().or(session["folder"].as_str()) {
        parts.push(place.to_string());
    }
    parts
}

#[derive(Args, Debug)]
pub struct SessionArgs {
    #[command(subcommand)]
    command: SessionCommand,
}

#[derive(Subcommand, Debug)]
enum SessionCommand {
    /// Print a session: its state, its current stage and last status, the
    /// questions and reviews waiting on the person, and the notes of its
    /// latest stage
    Show(ShowArgs),
    /// Wait until a session is in one of the given states, then print it as
    /// show does
    ///
    ///     pinrail session wait run_01J…
    ///     pinrail session wait ses_01J… --until finished --timeout 600
    ///
    /// A session already in one of the states is printed at once. The
    /// command exits with 4 when --timeout runs out.
    #[command(verbatim_doc_comment)]
    Wait(WaitArgs),
}

#[derive(Args, Debug)]
pub struct WaitArgs {
    /// The session: a run, such as run_01J…, a session, such as ses_01J…,
    /// or an agent and its session, such as codex/ses_01J…
    target: String,
    /// The states to wait for, separated by commas, among needs_you,
    /// finished, working, idle, stopped and unknown
    #[arg(long, default_value = "finished,idle,needs_you,stopped")]
    until: String,
    /// Stop waiting after this many seconds and exit with 4. 0 waits
    /// indefinitely. PINRAIL_TIMEOUT sets this for every wait
    #[arg(long)]
    timeout: Option<u64>,
}

#[derive(Args, Debug)]
pub struct ShowArgs {
    /// The session: a run, such as run_01J…, a session, such as ses_01J…,
    /// or an agent and its session, such as codex/ses_01J…
    target: String,
}

pub fn session(client: &Client, args: SessionArgs, output: Output) -> Result<u8> {
    match args.command {
        SessionCommand::Show(args) => {
            let (agent, id) = resolve(client, &args.target)?;
            show(client, &agent, &id, output)
        }
        SessionCommand::Wait(args) => wait(client, args, output),
    }
}

/// Prints the session as `session show` does.
fn show(client: &Client, agent: &str, id: &str, output: Output) -> Result<u8> {
    let thread = client.get(
        &format!("/api/v1/sessions/{}/{}", segment(agent), segment(id)),
        &[("parts", "statuses,items".to_string())],
    )?;
    output.data(&thread, show_md);
    Ok(0)
}

/// Polls the session's wait route until it answers, then shows the
/// session; exits with 4 once the timeout runs out.
fn wait(client: &Client, args: WaitArgs, output: Output) -> Result<u8> {
    let (agent, id) = resolve(client, &args.target)?;
    let timeout = crate::wait_limit(args.timeout)?;
    let deadline = (timeout > 0).then(|| Instant::now() + Duration::from_secs(timeout));
    let path = format!("/api/v1/sessions/{}/{}/wait", segment(&agent), segment(&id));
    loop {
        let poll = match deadline {
            Some(deadline) => {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    eprintln!(
                        "pinrail: timed out after {timeout}s. Session {id} is not in any of these \
                         states: {}. To keep waiting, run: pinrail session wait {} --until {} \
                         --timeout {timeout}",
                        args.until, args.target, args.until
                    );
                    return Ok(crate::EXIT_TIMEOUT);
                }
                left.as_secs().clamp(1, Client::POLL_SECS)
            }
            None => Client::POLL_SECS,
        };
        if client
            .long_poll(&path, &[("until", args.until.clone())], poll)?
            .is_some()
        {
            return show(client, &agent, &id, output);
        }
    }
}

/// The agent and Pinrail's id of the session that `target` names: a run's
/// current session, a session by its id, or `agent/id`.
pub fn resolve(client: &Client, target: &str) -> Result<(String, String)> {
    if let Some((agent, id)) = target.split_once('/') {
        return Ok((agent.to_string(), id.to_string()));
    }
    let pair = |session: &Value| {
        Some((
            session["agent"].as_str()?.to_string(),
            session["id"].as_str()?.to_string(),
        ))
    };
    if target.starts_with("run_") {
        let run = client.get(&format!("/api/v1/runs/{}", segment(target)), &[])?;
        return match pair(&run["session"]) {
            Some(found) => Ok(found),
            None => bail!("run {target} has no session yet"),
        };
    }
    if target.starts_with("ses_") {
        // the search matches parts of ids too, so keep the exact one
        let found = client.get(
            "/api/v1/sessions",
            &[("q", target.to_string()), ("limit", "5".to_string())],
        )?;
        let exact = found["sessions"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|s| s["id"] == target)
            .and_then(pair);
        return match exact {
            Some(found) => Ok(found),
            None => bail!("no session {target}"),
        };
    }
    bail!("name a run, such as run_01J…, a session, such as ses_01J…, or agent/id")
}

/// A session: its name, agent, state and place; its stage and last status;
/// what waits on the person; and the notes of its latest stage in full.
fn show_md(thread: &Value) -> String {
    let session = &thread["session"];
    let mut md = format!(
        "{} ({})\n{}\n",
        name(session),
        session["id"].as_str().unwrap_or_default(),
        standing(session).join(" · ")
    );
    let statuses = thread["statuses"].as_array().cloned().unwrap_or_default();
    let started = statuses.iter().rposition(|s| s["kind"] == "start");
    let last = statuses.iter().rev().find(|s| s["kind"] != "note");
    match started {
        Some(at) => {
            let done = last.is_some_and(|s| s["kind"] == "done");
            md.push_str(&format!(
                "Stage: {}, {}\n",
                statuses[at]["text"].as_str().unwrap_or_default(),
                if done { "done" } else { "open" }
            ));
        }
        None => md.push_str("No stage started.\n"),
    }
    // a stage just started says no more than its name
    if let Some(last) = last.filter(|s| s["kind"] != "start") {
        md.push_str(&format!(
            "Last status: {} ({})\n",
            last["text"].as_str().unwrap_or_default(),
            crate::md::when(&last["at"])
        ));
    }
    let waiting: Vec<Value> = thread["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["status"] == "pending")
        .cloned()
        .collect();
    if !waiting.is_empty() {
        md.push_str("\nWaiting on the person:\n");
        md.push_str(&crate::md::reviews(&Value::Array(waiting)));
    }
    let notes: Vec<&Value> = statuses[started.unwrap_or(0)..]
        .iter()
        .filter(|s| s["kind"] == "note")
        .collect();
    if !notes.is_empty() {
        md.push_str("\nNotes in this stage:\n");
        for note in notes {
            md.push_str(&format!(
                "\n{}\n{}\n",
                crate::md::when(&note["at"]),
                note["text"].as_str().unwrap_or_default().trim_end()
            ));
        }
    }
    md
}
