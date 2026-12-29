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
/// A session whose agent exited is stopped, whatever else it asks of the
/// person: the core calls it finished until they have seen its last turn.
fn standing(session: &Value) -> Vec<String> {
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let mut parts = vec![text(&session["agent"])];
    let attention = text(&session["attention"]);
    if is_stopped(session) {
        if attention == "needs_you" {
            parts.push("needs you".to_string());
        }
        parts.push(format!("stopped{}", how_ended(session)));
    } else {
        parts.push(attention.replace('_', " "));
    }
    if !session["archived_at"].is_null() {
        parts.push("archived".to_string());
    }
    if let Some(place) = session["repo"].as_str().or(session["folder"].as_str()) {
        parts.push(place.to_string());
    }
    parts
}

/// Whether the session's agent has exited or was stopped.
fn is_stopped(session: &Value) -> bool {
    session["attention"] == "stopped" || session["presence"]["state"] == "stopped"
}

/// How a stopped session's agent ended, as ` (exited with code 1)`: from its
/// latest run, or from what its hooks reported when Pinrail did not run it.
/// Empty for one stopped on purpose.
fn how_ended(session: &Value) -> String {
    let end = &session["run_end"];
    let reason = end["reason"]
        .as_str()
        .or(session["presence"]["stop_reason"].as_str());
    match (reason, &end["exit_code"], end["exit_signal"].as_str()) {
        (None | Some("stopped"), ..) => String::new(),
        (Some("exited"), _, Some(signal)) => format!(" (ended by signal {signal})"),
        (Some("exited"), Value::Number(code), _) => format!(" (exited with code {code})"),
        (Some(reason), ..) => format!(" ({})", reason.replace('_', " ")),
    }
}

#[derive(Args, Debug)]
pub struct ArchiveArgs {
    /// The session: a run, such as run_01J…, a session, such as ses_01J…,
    /// an agent and its session, such as codex/ses_01J…, or the handle
    /// this agent started it with
    target: String,
}

/// `pinrail archive` and `pinrail unarchive`: archives the session, or
/// brings it back.
pub fn archive(client: &Client, args: &ArchiveArgs, archived: bool, output: Output) -> Result<u8> {
    let (agent, id) = resolve_own(client, &args.target)?;
    let mut path = format!(
        "/api/v1/sessions/{}/{}/archive",
        segment(&agent),
        segment(&id)
    );
    // the session whose agent asks: the core refuses one it did not start
    if let Some(me) = acting_session() {
        let part = |field: &str| me[field].as_str().unwrap_or_default().to_string();
        let me = format!("{}/{}", part("agent"), part("session"));
        path.push_str(&format!("?by={}", segment(&me)));
    }
    if archived {
        client.put(&path)?;
    } else {
        client.delete(&path)?;
    }
    let done = serde_json::json!({"agent": agent, "session": id, "archived": archived});
    output.data(&done, |_| {
        if archived {
            format!("Archived {id}. To bring it back, run: pinrail unarchive {id}\n")
        } else {
            format!("Unarchived {id}.\n")
        }
    });
    Ok(0)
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
    /// Print a session's stages, one a line: its name, state, when it
    /// started and how long it took, its last status, and what it holds
    ///
    ///     pinrail session outline run_01J…
    ///
    /// Read the stages you need with session show --stage.
    #[command(verbatim_doc_comment)]
    Outline(TargetArgs),
    /// Wait until a session is in one of the given states, then print it as
    /// show does; or, with --news, wait for news of several sessions
    ///
    ///     pinrail session wait run_01J…
    ///     pinrail session wait ses_01J… --until finished --timeout 600
    ///     pinrail session wait api web --news
    ///     pinrail session wait --mine --news
    ///
    /// A session already in one of the states is printed at once. The
    /// command exits with 4 when --timeout runs out.
    ///
    /// News is a stage that ended, a note, a question or a review that
    /// waits for the person, a turn that ended, or an agent that exited.
    /// Each piece is printed once: news that came since the last wait is
    /// printed at once.
    #[command(verbatim_doc_comment)]
    Wait(WaitArgs),
}

#[derive(Args, Debug)]
pub struct WaitArgs {
    /// The session: a run, such as run_01J…, a session, such as ses_01J…,
    /// an agent and its session, such as codex/ses_01J…, or a handle:
    /// of a session this agent started, of one with the same parent, or
    /// parent, for the session that started this one. Several with --news
    #[arg(required_unless_present = "mine", value_name = "TARGET")]
    targets: Vec<String>,
    /// With --news, every session this agent's session started, also those
    /// it starts while the command waits
    #[arg(long, requires = "news", conflicts_with = "targets")]
    mine: bool,
    /// Wait for the next news of the sessions, and print it
    #[arg(long, conflicts_with = "until")]
    news: bool,
    #[command(flatten)]
    until: Until,
}

/// What a wait on a session waits for, and for how long.
#[derive(Args, Debug)]
pub(crate) struct Until {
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
pub struct SendArgs {
    /// The session: a run, such as run_01J…, a session, such as ses_01J…,
    /// an agent and its session, such as codex/ses_01J…, or a handle:
    /// of a session this agent started, of one with the same parent, or
    /// parent, for the session that started this one. Left out with --to or
    /// --mine
    #[arg(value_name = "TARGET", required_unless_present_any = ["to", "mine"])]
    target: Option<String>,
    /// The message, or - to read it from stdin
    #[arg(value_name = "TEXT")]
    text: Option<String>,
    /// Send it to each of these sessions, separated by commas and named as
    /// TARGET is
    #[arg(long, value_name = "TARGETS", value_delimiter = ',', conflicts_with_all = ["mine", "wait"])]
    to: Vec<String>,
    /// Send it to every running session that this agent's session started
    #[arg(long, conflicts_with = "wait")]
    mine: bool,
    /// Wait until the agent has received the message and is then in one
    /// of the --until states, and print the session as session show does
    #[arg(long)]
    wait: bool,
    #[command(flatten)]
    until: Until,
}

#[derive(Args, Debug)]
pub struct MessageArgs {
    #[command(subcommand)]
    command: MessageCommand,
}

#[derive(Subcommand, Debug)]
enum MessageCommand {
    /// Print a message: whether the agent received it, it waits or it was
    /// withdrawn, with the times, and its text
    Show(MessageId),
    /// Withdraw a message that still waits, so that the agent never
    /// receives it
    Withdraw(MessageId),
}

#[derive(Args, Debug)]
struct MessageId {
    /// The message's number, as pinrail send printed it
    #[arg(value_name = "NUMBER")]
    message: i64,
}

#[derive(Args, Debug)]
pub struct ShowArgs {
    /// The session: a run, such as run_01J…, a session, such as ses_01J…,
    /// an agent and its session, such as codex/ses_01J…, or a handle:
    /// of a session this agent started, of one with the same parent, or
    /// parent, for the session that started this one
    target: String,
    /// Print the thread of these stages instead, oldest first: a stage
    /// such as 3, a range such as 2-4, last, or several separated by
    /// commas, such as 1,3-5
    #[arg(long, value_name = "STAGES")]
    stage: Option<String>,
    /// With --stage, only these kinds of entries, separated by commas:
    /// prompts, replies, statuses, notes, questions, reviews, messages and
    /// comments
    #[arg(long, value_name = "KINDS", requires = "stage", value_parser = parse_kinds)]
    only: Option<String>,
}

#[derive(Args, Debug)]
pub struct TargetArgs {
    /// The session: a run, such as run_01J…, a session, such as ses_01J…,
    /// an agent and its session, such as codex/ses_01J…, or a handle:
    /// of a session this agent started, of one with the same parent, or
    /// parent, for the session that started this one
    target: String,
}

/// The kinds of thread entries `--only` keeps.
const KINDS: &[&str] = &[
    "prompts",
    "replies",
    "statuses",
    "notes",
    "questions",
    "reviews",
    "messages",
    "comments",
];

fn parse_kinds(text: &str) -> Result<String, String> {
    match text.split(',').find(|kind| !KINDS.contains(&kind.trim())) {
        Some(kind) => Err(format!("{kind} is none of {}", KINDS.join(", "))),
        None => Ok(text.to_string()),
    }
}

pub fn session(client: &Client, args: SessionArgs, output: Output) -> Result<u8> {
    match args.command {
        SessionCommand::Show(args) => {
            let (agent, id) = resolve(client, &args.target)?;
            match &args.stage {
                None => output.data(&thread(client, &agent, &id)?, show_md),
                Some(stages) => {
                    let thread = client.get(
                        &format!("/api/v1/sessions/{}/{}", segment(&agent), segment(&id)),
                        &[("stage", stages.clone())],
                    )?;
                    let only: Option<Vec<String>> = args
                        .only
                        .as_ref()
                        .map(|kinds| kinds.split(',').map(|k| k.trim().to_string()).collect());
                    output.data(&thread, |thread| stages_md(thread, only.as_deref()));
                }
            }
            Ok(0)
        }
        SessionCommand::Outline(args) => {
            let (agent, id) = resolve(client, &args.target)?;
            let thread = client.get(
                &format!("/api/v1/sessions/{}/{}", segment(&agent), segment(&id)),
                &[("parts", "outline".to_string())],
            )?;
            output.data(&thread, |thread| outline_md(thread, &args.target));
            Ok(0)
        }
        SessionCommand::Wait(args) => wait(client, args, output),
    }
}

/// The session's thread, with what `session show` prints of it.
fn thread(client: &Client, agent: &str, id: &str) -> Result<Value> {
    client.get(
        &format!("/api/v1/sessions/{}/{}", segment(agent), segment(id)),
        &[("parts", "statuses,items,messages".to_string())],
    )
}

fn wait(client: &Client, args: WaitArgs, output: Output) -> Result<u8> {
    if args.news {
        return wait_news(client, &args, output);
    }
    let [target] = args.targets.as_slice() else {
        bail!("without --news, name one session");
    };
    let (agent, id) = resolve(client, target)?;
    match wait_for(client, (&agent, &id), target, &args.until, &[])? {
        Some(thread) => {
            output.data(&thread, show_md);
            Ok(0)
        }
        None => Ok(crate::EXIT_TIMEOUT),
    }
}

/// Waits for news of the sessions named, or of those this agent's session
/// started, prints it, and then tells the core that it was printed: a wait
/// that is stopped before loses none.
fn wait_news(client: &Client, args: &WaitArgs, output: Output) -> Result<u8> {
    let Some(me) = acting_session() else {
        bail!(
            "pinrail session wait --news gives an agent's session its news once, and no agent \
             session was found: run it from an agent that sets its session id, such as \
             CLAUDE_CODE_SESSION_ID"
        );
    };
    let part = |field: &str| segment(me[field].as_str().unwrap_or_default());
    let base = format!(
        "/api/v1/sessions/{}/{}/news",
        part("agent"),
        part("session")
    );
    let mut query = Vec::new();
    if !args.mine {
        let named = args
            .targets
            .iter()
            .map(|target| resolve(client, target).map(|(agent, id)| format!("{agent}/{id}")))
            .collect::<Result<Vec<_>>>()?;
        query.push(("sessions", named.join(",")));
    }
    let timeout = crate::wait_limit(args.until.timeout)?;
    let deadline = (timeout > 0).then(|| Instant::now() + Duration::from_secs(timeout));
    loop {
        let poll = match deadline {
            Some(deadline) => {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    eprintln!(
                        "pinrail: timed out after {timeout}s with no news. To keep waiting, run \
                         the command again."
                    );
                    return Ok(crate::EXIT_TIMEOUT);
                }
                left.as_secs().clamp(1, Client::POLL_SECS)
            }
            None => Client::POLL_SECS,
        };
        let Some(found) = client.long_poll(&format!("{base}/wait"), &query, poll)? else {
            continue;
        };
        output.data(&found, news_md);
        let told: Vec<Value> = found["sessions"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|s| serde_json::json!({"id": s["session"]["id"], "event": s["event"]}))
            .collect();
        if !told.is_empty() {
            client.post(
                &format!("{base}/told"),
                Some(&serde_json::json!({ "sessions": told })),
            )?;
        }
        return Ok(0);
    }
}

/// The news of each session, under a line that says which it is and how it
/// stands.
fn news_md(found: &Value) -> String {
    let sessions = found["sessions"].as_array().cloned().unwrap_or_default();
    if sessions.is_empty() {
        return "No news, and none of these agents is running.\n".to_string();
    }
    let mut md = String::new();
    for each in &sessions {
        let session = &each["session"];
        if !md.is_empty() {
            md.push('\n');
        }
        let handle = each["handle"]
            .as_str()
            .map(|handle| format!("{handle} · "))
            .unwrap_or_default();
        md.push_str(&format!(
            "{handle}{} ({}) · {}\n",
            name(session),
            session["id"].as_str().unwrap_or_default(),
            standing(session).join(" · ")
        ));
        for piece in each["news"].as_array().into_iter().flatten() {
            md.push_str(&piece_md(piece));
        }
    }
    md
}

/// One piece of news, as an item of a list.
fn piece_md(piece: &Value) -> String {
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let line = match piece["kind"].as_str() {
        Some("stage") => {
            let ended = if piece["done"] == true {
                "done"
            } else {
                "ended by the next stage"
            };
            let stage = piece["stage"]
                .as_str()
                .map_or("Work".to_string(), |stage| format!("Stage \"{stage}\""));
            match piece["text"].as_str() {
                Some(last) => format!("{stage} {ended}: {last}"),
                None => format!("{stage} {ended}"),
            }
        }
        // the lines of a note stay in its item
        Some("note") => format!(
            "Note: {}",
            text(&piece["text"]).trim_end().replace('\n', "\n  ")
        ),
        Some("waiting") if piece["review"].is_object() => format!(
            "Waits for the person: {} {} \"{}\"",
            text(&piece["review"]["kind"]),
            text(&piece["review"]["id"]),
            text(&piece["review"]["title"])
        ),
        Some("waiting") => {
            let wait = &piece["wait"];
            let about = wait["summary"].as_str().or(wait["tool"].as_str());
            let about = about.map(|about| format!(" ({about})")).unwrap_or_default();
            format!("Waits for the person in its terminal{about}")
        }
        Some("ended") => {
            let how = how_ended(&serde_json::json!({ "run_end": piece }));
            format!("The agent has stopped{how}")
        }
        Some("turn") if piece["end"] == "failed" => "The agent's turn failed".to_string(),
        Some("turn") => "The agent finished its turn".to_string(),
        _ => return String::new(),
    };
    format!("- {line}\n")
}

/// Sends the session a message, as the person with the client `as_person`
/// gives, and with `--wait` waits for what the agent does with it.
pub fn send(client: &Client, args: SendArgs, output: Output) -> Result<u8> {
    let several = args.mine || !args.to.is_empty();
    // with --to or --mine, the message is the one argument
    let (target, text) = match (args.target, args.text) {
        (Some(text), None) if several => (None, text),
        (Some(_), Some(_)) if several => {
            bail!("with --to or --mine, give only the message, in quotes")
        }
        (Some(target), Some(text)) => (Some(target), text),
        _ => bail!("give the message, or - to read it from stdin"),
    };
    let text = if text == "-" {
        let mut text = String::new();
        std::io::Read::read_to_string(&mut std::io::stdin(), &mut text)?;
        text.trim_end().to_string()
    } else {
        text
    };
    if text.trim().is_empty() {
        bail!("the message is empty");
    }
    let Some(target) = target else {
        let targets = if args.mine {
            running_children(client)?
        } else {
            args.to
        };
        return send_each(client, &targets, &text, output);
    };
    let (agent, id) = resolve(client, &target)?;
    let mut sent = post_message(client, (&agent, &id), &text)?;
    let message = sent["id"].as_i64();
    if !args.wait {
        settle(client, &mut [&mut sent]);
        output.data(&sent, |sent| {
            // nothing runs the session to type it in
            if sent["route"] == "queue" && stopped(client, &agent, &id) {
                let mut line = plain_sent_line(message, &id);
                line.push_str(&format!(
                    "The session is stopped: the message waits until it is resumed with \
                     pinrail resume {target}\n"
                ));
                return line;
            }
            let mut line = sent_line(sent, &id);
            if let (Some(message), true) = (message, sent["state"] == "queued") {
                line.push_str(&format!(
                    "To withdraw it while it waits, run: pinrail message withdraw {message}\n"
                ));
            }
            line
        });
        return Ok(0);
    }
    if output.markdown {
        println!("{}", plain_sent_line(message, &id));
    }
    match wait_for_message(client, (&agent, &id), &target, &args.until, message)? {
        Some(thread) => {
            let both = serde_json::json!({ "message": sent, "thread": thread });
            output.data(&both, |both| show_md(&both["thread"]));
            Ok(0)
        }
        None => Ok(crate::EXIT_TIMEOUT),
    }
}

/// The sessions this agent's session started that run now, by their handles
/// or else their ids.
fn running_children(client: &Client) -> Result<Vec<String>> {
    let me = acting_session_path(
        "pinrail send --mine sends to the sessions an agent's session started",
    )?;
    let live = [("state", "live".to_string()), ("children_of", me)];
    let runs = client.get("/api/v1/runs", &live)?;
    let targets: Vec<String> = runs["runs"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|run| {
            let id = || run["session"]["id"].as_str();
            Some(run["handle"].as_str().or_else(id)?.to_string())
        })
        .collect();
    if targets.is_empty() {
        bail!("none of the sessions that this agent started is running");
    }
    Ok(targets)
}

/// Sends `text` to each session, and prints how it went for each. Exits
/// with 1 when one of them did not get it.
fn send_each(client: &Client, targets: &[String], text: &str, output: Output) -> Result<u8> {
    let mut sent: Vec<Value> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for target in targets.iter().map(|t| t.trim()).filter(|t| !t.is_empty()) {
        let result = resolve(client, target).and_then(|(agent, id)| {
            // two names of one session get it once
            if !seen.insert((agent.clone(), id.clone())) {
                return Ok(None);
            }
            let message = post_message(client, (&agent, &id), text)?;
            Ok(Some(serde_json::json!({
                "target": target, "agent": agent, "id": id, "message": message
            })))
        });
        match result {
            Ok(one) => sent.extend(one),
            Err(error) => sent.push(serde_json::json!({
                "target": target, "error": format!("{error:#}")
            })),
        }
    }
    let mut messages: Vec<&mut Value> = sent
        .iter_mut()
        .filter_map(|one| one.get_mut("message"))
        .collect();
    settle(client, &mut messages);
    let failed = sent.iter().any(|one| one["error"].is_string());
    output.data(&serde_json::json!({ "sent": sent }), |all| {
        all["sent"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|one| {
                let target = one["target"].as_str().unwrap_or_default();
                match one["error"].as_str() {
                    Some(error) => format!("Not sent to {target}: {error}\n"),
                    None => sent_line(&one["message"], target),
                }
            })
            .collect()
    });
    Ok(u8::from(failed))
}

/// Sends the session `text` as the person, or as the agent of this
/// session, and answers the message as the core records it.
pub(crate) fn post_message(
    client: &Client,
    (agent, id): (&str, &str),
    text: &str,
) -> Result<Value> {
    let mut body = serde_json::json!({ "text": text });
    if let Some(from) = acting_session() {
        body["from"] = from;
    }
    client.post(
        &format!(
            "/api/v1/sessions/{}/{}/messages",
            segment(agent),
            segment(id)
        ),
        Some(&body),
    )
}

/// Waits as `wait_for` does, once the agent has received `message`.
pub(crate) fn wait_for_message(
    client: &Client,
    session: (&str, &str),
    target: &str,
    until: &Until,
    message: Option<i64>,
) -> Result<Option<Value>> {
    let extra: Vec<_> = message
        .map(|m| ("message", m.to_string()))
        .into_iter()
        .collect();
    wait_for(client, session, target, until, &extra)
}

/// Whether the session is stopped and Pinrail can resume it; false when
/// that cannot be read.
fn stopped(client: &Client, agent: &str, id: &str) -> bool {
    let path = format!("/api/v1/sessions/{}/{}", segment(agent), segment(id));
    // an empty list of parts reads the session alone
    client
        .get(&path, &[("parts", String::new())])
        .is_ok_and(|shown| {
            is_stopped(&shown["session"]) && shown["session"]["resume"]["resume"] == true
        })
}

/// How long `send` waits to see whether an idle agent receives a message.
const SETTLE_FOR: Duration = Duration::from_secs(3);

/// Reads the messages again until each was received or waits for a reason,
/// for at most [`SETTLE_FOR`] in all: one to an idle agent is typed and
/// confirmed a moment after it is sent.
fn settle(client: &Client, messages: &mut [&mut Value]) {
    let deadline = Instant::now() + SETTLE_FOR;
    let open = |m: &Value| match m["state"].as_str() {
        Some("typing") => true,
        Some("queued") => m["route"] == "type" && m["held"].is_null(),
        // a core that does not say
        _ => false,
    };
    while Instant::now() < deadline && messages.iter().any(|m| open(m)) {
        std::thread::sleep(Duration::from_millis(150));
        for message in messages.iter_mut().filter(|m| open(m)) {
            let id = message["id"].as_i64().unwrap_or_default();
            match client.get(&format!("/api/v1/messages/{id}"), &[]) {
                Ok(now) => **message = now,
                Err(_) => return,
            }
        }
    }
}

/// Whether the agent received the message, or why it waits; `None` from a
/// core that does not say.
fn message_state(message: &Value) -> Option<String> {
    let at = |field: &str| crate::md::when(&message[field]);
    let state = match message["state"].as_str()? {
        "delivered" => format!("received by the agent {}", at("delivered_at")),
        "withdrawn" => format!("withdrawn {}", at("withdrawn_at")),
        "claimed" => "being handed to the agent".to_string(),
        "typing" => "typed into the agent's terminal, and not confirmed yet".to_string(),
        "typed" => "typed into the agent's terminal, which this agent cannot confirm".to_string(),
        "unconfirmed" => {
            "typed into the agent's terminal, but not confirmed: the agent may not have received it"
                .to_string()
        }
        _ if message["route"] != "type" => {
            "waiting for the agent's next pinrail status".to_string()
        }
        _ => match message["held"].as_str() {
            Some("starting") => "waiting until the agent has started",
            Some("working") => "waiting until the agent finishes its turn",
            Some("needs_input") => "waiting until the agent gets an answer in its terminal",
            Some("not_foreground") => "waiting until the agent holds its terminal again",
            _ => "waiting until the agent is idle",
        }
        .to_string(),
    };
    Some(state)
}

/// Whether the agent has yet to receive the message.
fn message_waits(message: &Value) -> bool {
    matches!(
        message["state"].as_str(),
        Some("queued" | "claimed" | "typing" | "unconfirmed")
    )
}

/// `pinrail message`: prints a message by its number, once it is taken back
/// for `withdraw`.
pub fn message(client: Client, args: MessageArgs, output: Output) -> Result<u8> {
    let found = match args.command {
        MessageCommand::Show(MessageId { message }) => {
            client.get(&format!("/api/v1/messages/{message}"), &[])?
        }
        MessageCommand::Withdraw(MessageId { message }) => {
            let mut body = serde_json::json!({});
            if let Some(from) = acting_session() {
                body["from"] = from;
            }
            crate::runs::as_person(client)?
                .post(&format!("/api/v1/messages/{message}/withdraw"), Some(&body))?
        }
    };
    output.data(&found, |message| {
        let to = &message["session"];
        let name = to["handle"].as_str().or(to["name"].as_str());
        format!(
            "Message {} to {} ({}): {}\nSent by {} {}\n\n{}\n",
            message["id"],
            name.unwrap_or("the session").replace(['\n', '\r'], " "),
            to["id"].as_str().unwrap_or_default(),
            message_state(message).unwrap_or_default(),
            crate::md::sender(message),
            crate::md::when(&message["sent_at"]),
            message["text"].as_str().unwrap_or_default().trim_end()
        )
    });
    Ok(0)
}

fn sent_line(message: &Value, session: &str) -> String {
    let plain = plain_sent_line(message["id"].as_i64(), session);
    match message_state(message) {
        Some(state) => format!("{}: {state}.\n", plain.trim_end().trim_end_matches('.')),
        None => plain,
    }
}

fn plain_sent_line(message: Option<i64>, session: &str) -> String {
    match message {
        Some(message) => format!("Sent message {message} to {session}.\n"),
        None => format!("Sent the message to {session}.\n"),
    }
}

/// Polls the session's wait route until it answers, with `extra` added to
/// what it waits for, and answers the session's thread as `session show`
/// prints it; `None` once the timeout runs out, which it reports on stderr.
pub(crate) fn wait_for(
    client: &Client,
    (agent, id): (&str, &str),
    target: &str,
    until: &Until,
    extra: &[(&str, String)],
) -> Result<Option<Value>> {
    let timeout = crate::wait_limit(until.timeout)?;
    let deadline = (timeout > 0).then(|| Instant::now() + Duration::from_secs(timeout));
    let path = format!("/api/v1/sessions/{}/{}/wait", segment(agent), segment(id));
    let mut query = vec![("until", until.until.clone())];
    query.extend(extra.iter().map(|(k, v)| (*k, v.clone())));
    loop {
        let poll = match deadline {
            Some(deadline) => {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    eprintln!(
                        "pinrail: timed out after {timeout}s. Session {id} is not in any of these \
                         states: {}. To keep waiting, run: pinrail session wait {} --until {} \
                         --timeout {timeout}",
                        until.until, target, until.until
                    );
                    return Ok(None);
                }
                left.as_secs().clamp(1, Client::POLL_SECS)
            }
            None => Client::POLL_SECS,
        };
        if client.long_poll(&path, &query, poll)?.is_some() {
            return thread(client, agent, id).map(Some);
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
            &[
                ("q", target.to_string()),
                ("limit", "5".to_string()),
                ("include_archived", "true".to_string()),
            ],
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
    if is_handle(target) {
        let found = by_handle(client, target)?;
        if let Some(found) = pair(&found) {
            return Ok(found);
        }
    }
    bail!("name a run, such as run_01J…, a session, such as ses_01J…, agent/id, or a handle")
}

/// Whether `target` is written as a handle rather than an id.
pub(crate) fn is_handle(target: &str) -> bool {
    !target.is_empty()
        && !target.contains('/')
        && !target.starts_with("run_")
        && !target.starts_with("ses_")
}

/// The session that `target` names, as [`resolve`] finds it, for a command
/// that only the session's parent may use by its handle.
pub fn resolve_own(client: &Client, target: &str) -> Result<(String, String)> {
    if is_handle(target) {
        check_own(&by_handle(client, target)?, target)?;
    }
    resolve(client, target)
}

/// Refuses a session found by its handle that this agent did not start.
fn check_own(found: &Value, handle: &str) -> Result<()> {
    // a core older than this command finds only the agent's own
    match found["relation"].as_str() {
        None | Some("child") => Ok(()),
        _ => bail!(
            "this agent did not start {handle}: only the agent that started a session can \
             stop it, resume it, archive it or read its output by its handle"
        ),
    }
}

/// The session that `handle` names for this agent's session: one it
/// started, the one that started it, or one that the same session started.
/// With its latest run, as the core answers them.
fn by_handle(client: &Client, handle: &str) -> Result<Value> {
    let Some(me) = acting_session() else {
        bail!(
            "{handle} is not an id, and only an agent can use a handle, and no agent session was \
             found: name the run, such as run_01J…"
        );
    };
    let path = format!(
        "/api/v1/sessions/{}/{}/handles/{}",
        segment(me["agent"].as_str().unwrap_or_default()),
        segment(me["session"].as_str().unwrap_or_default()),
        segment(handle)
    );
    match client.get(&path, &[]) {
        Ok(found) => Ok(found),
        Err(error)
            if error
                .downcast_ref::<crate::api::ApiError>()
                .is_some_and(|e| e.status == 404) =>
        {
            if handle == "parent" {
                bail!("no other agent started this agent's session");
            }
            bail!(
                "no session that this agent started has the handle {handle}, and no session \
                 with the same parent shares it"
            )
        }
        Err(error) => Err(error),
    }
}

/// The run that `target` names: a run's id, or the latest run of the
/// session this agent started with the handle `target`.
pub fn resolve_run(client: &Client, target: &str) -> Result<String> {
    if target.starts_with("run_") || !is_handle(target) {
        return Ok(target.to_string());
    }
    let found = by_handle(client, target)?;
    check_own(&found, target)?;
    match found["run"].as_str() {
        Some(run) => Ok(run.to_string()),
        None => bail!("the session with the handle {target} has no run"),
    }
}

/// A session: its name, agent, state and place; its stage and last status;
/// what waits on the person; and the notes of its latest stage in full.
pub(crate) fn show_md(thread: &Value) -> String {
    let session = &thread["session"];
    let mut md = format!(
        "{} ({})\n{}\n",
        name(session),
        session["id"].as_str().unwrap_or_default(),
        standing(session).join(" · ")
    );
    if is_stopped(session) && session["resume"]["resume"] == true {
        md.push_str(&format!(
            "The agent is not running. To continue the session, run: pinrail resume {}\n",
            session["id"].as_str().unwrap_or_default()
        ));
    }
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
    let messages: Vec<&Value> = thread["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|m| message_waits(m))
        .collect();
    if !messages.is_empty() {
        md.push_str("\nMessages the agent has not received:\n");
        for message in messages {
            let first = message["text"].as_str().unwrap_or_default();
            md.push_str(&format!(
                "- {} from {}, sent {}: {}\n  {}\n",
                message["id"],
                crate::md::sender(message),
                crate::md::when(&message["sent_at"]),
                message_state(message).unwrap_or_default(),
                first.trim().lines().next().unwrap_or_default()
            ));
        }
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

/// A session that this agent's session started, as an item of a list: its
/// handle, name, state and place, its `run`, its stage and its last status.
/// The state is bold when the session waits on the person or has stopped.
pub(crate) fn child_md(session: &Value, handle: Option<&str>, run: &str) -> String {
    let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
    let mut parts: Vec<String> = handle.map(str::to_string).into_iter().collect();
    parts.push(format!("{} ({})", name(session), text(&session["id"])));
    parts.extend(standing(session).into_iter().map(|part| {
        if part == "needs you" || (is_stopped(session) && part.starts_with("stopped")) {
            format!("**{part}**")
        } else {
            part
        }
    }));
    parts.push(run.to_string());
    let status = &session["status"];
    let mut stands = match session["title"].as_str() {
        Some(stage) => {
            let done = status["kind"] == "done";
            format!("Stage: {stage}, {}", if done { "done" } else { "open" })
        }
        None => "No stage started.".to_string(),
    };
    // a stage just started says no more than its name
    if status.is_object() && status["kind"] != "start" {
        stands.push_str(&format!(
            " · Last status: {} ({})",
            text(&status["text"]),
            crate::md::when(&status["at"])
        ));
    }
    format!("- {}\n  {stands}\n", parts.join(" · "))
}

/// The session's name and id, as the first line of what is printed of it.
fn heading(thread: &Value) -> String {
    let session = &thread["session"];
    format!(
        "{} ({})\n",
        name(session),
        session["id"].as_str().unwrap_or_default()
    )
}

/// `2 prompts`, `1 note`.
fn counted(count: u64, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

/// How long from `from` to `to`, as `40 s`, `12 min` or `1 h 25 min`.
fn took(from: &Value, to: &Value) -> Option<String> {
    let at = |v: &Value| chrono::DateTime::parse_from_rfc3339(v.as_str()?).ok();
    let seconds = (at(to)? - at(from)?).num_seconds().max(0);
    Some(match seconds {
        s if s < 60 => format!("{s} s"),
        s if s < 3600 => format!("{} min", s / 60),
        s => format!("{} h {} min", s / 3600, s % 3600 / 60),
    })
}

/// A stage a line: its number, name, state, start and length, its last
/// status unless that only names it, and how many of each kind of entry
/// it holds.
fn outline_md(thread: &Value, target: &str) -> String {
    let stages = thread["outline"].as_array().cloned().unwrap_or_default();
    let mut md = heading(thread);
    if stages.is_empty() {
        md.push_str("\nNo stage started, and nothing in the thread.\n");
        return md;
    }
    md.push('\n');
    for stage in &stages {
        let mut parts = vec![stage["stage"].to_string()];
        match stage["name"].as_str() {
            Some(name) => {
                parts.push(name.to_string());
                parts.push(stage["state"].as_str().unwrap_or_default().to_string());
                let mut when = crate::md::when(&stage["started_at"]);
                if let Some(length) = took(&stage["started_at"], &stage["ended_at"]) {
                    when.push_str(&format!(", {length}"));
                }
                parts.push(when);
            }
            None => parts.push("Before the first stage".to_string()),
        }
        let last = &stage["last_status"];
        if last["kind"] != "start"
            && let Some(text) = last["text"].as_str()
        {
            parts.push(text.to_string());
        }
        let counts = &stage["counts"];
        let held: Vec<String> = [
            ("prompts", "prompt"),
            ("notes", "note"),
            ("questions", "question"),
            ("reviews", "review"),
            ("messages", "message"),
            ("comments", "comment"),
        ]
        .iter()
        .filter_map(|(many, one)| {
            let count = counts[*many].as_u64().filter(|c| *c > 0)?;
            Some(counted(count, one, many))
        })
        .collect();
        if !held.is_empty() {
            parts.push(held.join(", "));
        }
        md.push_str(&format!("- {}\n", parts.join(" · ")));
    }
    let example = stages
        .iter()
        .rev()
        .find(|s| s["stage"].as_i64().is_some_and(|n| n > 0))
        .map_or("last".to_string(), |s| s["stage"].to_string());
    md.push_str(&format!(
        "\nRead stages with: pinrail session show {target} --stage {example}\n"
    ));
    md
}

/// The entries of the chosen stages, oldest first, each under its time and
/// what it is; with `only`, those of these kinds.
fn stages_md(thread: &Value, only: Option<&[String]>) -> String {
    let wanted = |kind: &str| only.is_none_or(|kinds| kinds.iter().any(|k| k == kind));
    let text = |v: &Value| v.as_str().unwrap_or_default().trim_end().to_string();
    // (time, what it is, its body)
    let mut entries: Vec<(String, String, String)> = Vec::new();
    let list = |key: &str| thread[key].as_array().cloned().unwrap_or_default();
    for turn in list("turns") {
        if wanted("prompts")
            && let Some(prompt) = turn["prompt"].as_str()
        {
            entries.push((
                text(&turn["started_at"]),
                "Prompt".into(),
                prompt.trim_end().into(),
            ));
        }
        if wanted("replies") {
            for reply in turn["replies"].as_array().into_iter().flatten() {
                entries.push((text(&reply["at"]), "Reply".into(), text(&reply["text"])));
            }
        }
    }
    for status in list("statuses") {
        let at = text(&status["at"]);
        let said = text(&status["text"]);
        match status["kind"].as_str() {
            Some("note") if wanted("notes") => entries.push((at, "Note".into(), said)),
            Some("note") => {}
            _ if !wanted("statuses") => {}
            Some("start") => {
                let what = format!("Started stage {}: {said}", status["stage"]);
                entries.push((at, what, String::new()));
            }
            Some("done") => entries.push((at, format!("Done: {said}"), String::new())),
            _ => entries.push((at, format!("Status: {said}"), String::new())),
        }
    }
    for item in list("items") {
        let question = item["kind"] == "question";
        if !wanted(if question { "questions" } else { "reviews" }) {
            continue;
        }
        let mut what = if question {
            format!("Question {}", text(&item["id"]))
        } else {
            format!("Review {} · {}", text(&item["id"]), text(&item["plugin"]))
        };
        what.push_str(&format!(
            " · {}: {}",
            text(&item["status"]),
            text(&item["title"])
        ));
        if let Some(summary) = crate::md::summary_line(&item["decision"]["summary"]) {
            what.push_str(&format!(" · {summary}"));
        }
        entries.push((text(&item["created_at"]), what, String::new()));
    }
    if wanted("messages") {
        for message in list("messages") {
            let relation = match message["from"]["relation"].as_str() {
                Some(relation @ ("parent" | "child" | "sibling")) => format!(", its {relation}"),
                _ => String::new(),
            };
            let what = format!("Message from {}{relation}", crate::md::sender(&message));
            entries.push((text(&message["sent_at"]), what, text(&message["text"])));
        }
    }
    if wanted("comments") {
        for comment in list("comments") {
            let what = format!("Comment on {}", text(&comment["item"]["key"]));
            entries.push((text(&comment["created_at"]), what, text(&comment["body"])));
        }
    }
    // the times are ISO, so they sort as text; the sort keeps the order
    // of entries at the same time
    entries.sort_by(|a, b| a.0.cmp(&b.0));
    let mut md = heading(thread);
    if entries.is_empty() {
        md.push_str("\nNothing in these stages.\n");
    }
    for (at, what, body) in entries {
        md.push_str(&format!(
            "\n{} · {what}\n",
            crate::md::when(&Value::String(at))
        ));
        if !body.is_empty() {
            md.push_str(&body);
            md.push('\n');
        }
    }
    md
}

/// The session of the agent the CLI runs under, as `{agent, session}` with
/// the agent's own id: what a run it starts or a message it sends comes
/// from.
pub(crate) fn acting_session() -> Option<Value> {
    let agent = pinrail_runtime::detect::detect()?;
    let session = pinrail_runtime::detect::session()?;
    Some(serde_json::json!({"agent": agent, "session": session}))
}

/// The session of the agent the CLI runs under, as `<agent>/<session>`, for
/// a command with --mine; `what` says what the command does, for the error
/// when no agent session is found.
pub(crate) fn acting_session_path(what: &str) -> Result<String> {
    let Some(me) = acting_session() else {
        bail!(
            "{what}, and no agent session was found: run it from an agent that sets its \
             session id, such as CLAUDE_CODE_SESSION_ID"
        );
    };
    let part = |field: &str| me[field].as_str().unwrap_or_default().to_string();
    Ok(format!("{}/{}", part("agent"), part("session")))
}
