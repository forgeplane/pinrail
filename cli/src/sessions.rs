//! `pinrail sessions`: the agents' sessions that Pinrail knows about,
//! whether Pinrail started them or not, latest first.

use anyhow::Result;
use clap::Args;
use serde_json::Value;

use crate::Output;
use crate::api::Client;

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
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let name = session["name"]
        .as_str()
        .or(session["generated_name"].as_str())
        .unwrap_or("Unnamed");
    let mut parts = vec![
        format!("{name} ({})", text(&session["id"])),
        text(&session["agent"]),
        text(&session["attention"]).replace('_', " "),
    ];
    let place = match (session["repo"].as_str(), session["folder"].as_str()) {
        (Some(repo), _) => repo.to_string(),
        (None, Some(folder)) => folder.to_string(),
        (None, None) => String::new(),
    };
    if !place.is_empty() {
        parts.push(place);
    }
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
