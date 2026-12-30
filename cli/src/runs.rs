//! `pinrail agents`, `start`, `resume`, `runs`, `output`, `stop` and
//! `host status`: the
//! agents Pinrail runs in its terminal host, for the person at their own
//! terminal. All but `agents` act as the person, with the person token the
//! app writes to the data folder while the setting `/runtime/cli_control`
//! is on.

use std::path::PathBuf;

use anyhow::{Context, Result};
use clap::{Args, Subcommand};
use serde_json::{Value, json};

use crate::Output;
use crate::api::{Client, segment};

#[derive(Args, Debug)]
pub struct StartArgs {
    /// The agent to start, such as claude-code or codex
    agent: String,
    /// The folder to start it in; the current folder by default. With
    /// --host, a folder on that host
    #[arg(long)]
    folder: Option<PathBuf>,
    /// Start a chat: a session with no folder of yours and no repository,
    /// for a question or a throwaway task. Pinrail makes a folder for it,
    /// and never deletes the files in it
    #[arg(long, conflicts_with = "folder")]
    chat: bool,
    /// The host to start it on, by its name or id in Settings › Hosts;
    /// this computer by default. Needs --folder or --chat: quote a
    /// folder that starts with ~, for the home folder on the host
    #[arg(long, requires = "folder")]
    host: Option<String>,
    /// The first task, typed in as the agent's first prompt
    #[arg(long)]
    task: Option<String>,
    /// The session's name in the app, as renaming it there gives it
    #[arg(long)]
    name: Option<String>,
    /// A handle to name the session by in send, session, output and stop,
    /// in place of its run: lowercase letters, digits, - and _. It never
    /// changes. The other agents that this agent starts can use it too, in
    /// send and session
    #[arg(long)]
    handle: Option<String>,
    /// Keep the handle from the other agents that this agent starts
    #[arg(long, requires = "handle")]
    private: bool,
    /// Attach this terminal to the agent once it has started
    #[arg(long, conflicts_with = "wait")]
    attach: bool,
    /// Wait until the agent has worked on its first prompt and is then in
    /// one of the --until states, and print the session as session show
    /// does
    #[arg(long)]
    wait: bool,
    #[command(flatten)]
    until: crate::sessions::Until,
    /// Extra arguments for the agent, after `--`. Arguments that turn its
    /// permission checks off are refused.
    #[arg(last = true)]
    args: Vec<String>,
}

#[derive(Args, Debug)]
pub struct ResumeArgs {
    /// The session: a run, such as run_01J…, a session, such as ses_01J…,
    /// an agent and its session, such as codex/ses_01J…, or the handle
    /// this agent started it with
    target: String,
    /// A message to send once the agent has resumed, as send does
    #[arg(long)]
    task: Option<String>,
    /// The folder to resume it in, when the one it worked in is gone
    #[arg(long)]
    folder: Option<PathBuf>,
    /// Attach this terminal to the agent once it has resumed
    #[arg(long, conflicts_with = "wait")]
    attach: bool,
    /// Wait until the agent has received the --task message and is then
    /// in one of the --until states, and print the session as session
    /// show does
    #[arg(long, requires = "task")]
    wait: bool,
    #[command(flatten)]
    until: crate::sessions::Until,
}

#[derive(Args, Debug)]
pub struct AgentsArgs {
    /// Look for the agents' programs again, as after installing one,
    /// instead of answering with what Pinrail last found
    #[arg(long)]
    refresh: bool,
}

#[derive(Args, Debug)]
pub struct RunsArgs {
    /// Only the runs whose agent is still running
    #[arg(long)]
    live: bool,
    /// The sessions this agent's session started with pinrail start, each
    /// with its handle, state, stage, last status and latest run
    #[arg(long)]
    mine: bool,
    /// With --mine, every run of each session, not only the latest
    #[arg(long, requires = "mine")]
    all: bool,
}

#[derive(Args, Debug)]
pub struct StopArgs {
    /// The run to stop, such as run_01J…, or the handle this agent
    /// started it with
    run: String,
    /// Stop the agent at once, without giving it 2 seconds to exit
    #[arg(long)]
    force: bool,
}

#[derive(Args, Debug)]
pub struct OutputArgs {
    /// The run to read, such as run_01J…, or the handle this agent
    /// started it with
    run: String,
    /// How many of the last lines to print, at most 500
    #[arg(long, default_value_t = 20)]
    lines: usize,
    /// Wait until the output contains this text, then print the output
    #[arg(long, value_name = "TEXT")]
    wait_for: Option<String>,
    /// With --wait-for, how many seconds to wait
    #[arg(long, default_value_t = 60, requires = "wait_for")]
    timeout: u64,
}

#[derive(Args, Debug)]
pub struct HostArgs {
    #[command(subcommand)]
    command: HostCommand,
}

#[derive(Subcommand, Debug)]
enum HostCommand {
    /// Print the terminal host's state and its terminals as JSON, for
    /// diagnosis
    Status,
}

/// The path of the person token the app writes for the CLI.
pub fn person_token_path() -> PathBuf {
    crate::server::data_dir().join("person-token")
}

/// The client, acting as the person, or why it cannot.
pub fn as_person(client: Client) -> Result<Client> {
    let path = person_token_path();
    let token = std::fs::read_to_string(&path).map_err(|_| {
        anyhow::anyhow!(
            "this command acts as you, and needs the setting /runtime/cli_control on. \
             Pinrail then writes your person token to {}, which this command reads. \
             Every program you run can read that file too, agents included.",
            path.display()
        )
    })?;
    Ok(client.with_person_token(token.trim().to_string()))
}

/// The size of the terminal on standard output, if it is one.
#[allow(unsafe_code)]
pub fn terminal_size() -> Option<(u16, u16)> {
    #[cfg(unix)]
    {
        // SAFETY: a winsize is plain integers, for which zero is valid, and
        // TIOCGWINSZ writes one into the struct it is given.
        let mut size: libc::winsize = unsafe { std::mem::zeroed() };
        // SAFETY: as above; the descriptor is only read.
        let ok = unsafe { libc::ioctl(libc::STDOUT_FILENO, libc::TIOCGWINSZ, &mut size) } == 0;
        (ok && size.ws_col > 0 && size.ws_row > 0).then_some((size.ws_col, size.ws_row))
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Console::{
            CONSOLE_SCREEN_BUFFER_INFO, GetConsoleScreenBufferInfo, GetStdHandle, STD_OUTPUT_HANDLE,
        };
        // SAFETY: the info is plain data the call fills; the handle is the
        // process's own standard output, which it does not close.
        let mut info: CONSOLE_SCREEN_BUFFER_INFO = unsafe { std::mem::zeroed() };
        let ok =
            unsafe { GetConsoleScreenBufferInfo(GetStdHandle(STD_OUTPUT_HANDLE), &mut info) } != 0;
        let window = info.srWindow;
        let (cols, rows) = (
            window.Right - window.Left + 1,
            window.Bottom - window.Top + 1,
        );
        (ok && cols > 0 && rows > 0).then_some((cols as u16, rows as u16))
    }
    #[cfg(not(any(unix, windows)))]
    None
}

/// The id of the host that the person calls `wanted`, by its id or its
/// name in Settings › Hosts.
fn host_id(client: &Client, wanted: &str) -> Result<String> {
    let listed = client.get("/api/v1/hosts", &[])?;
    let hosts = listed["hosts"].as_array().cloned().unwrap_or_default();
    let found = hosts
        .iter()
        .find(|host| text(&host["id"]) == wanted)
        .or_else(|| {
            hosts
                .iter()
                .find(|host| text(&host["name"]).eq_ignore_ascii_case(wanted))
        });
    if let Some(host) = found {
        return Ok(text(&host["id"]).to_string());
    }
    let names: Vec<&str> = hosts.iter().map(|host| text(&host["name"])).collect();
    anyhow::bail!(
        "no host is called {wanted}. The hosts in Settings › Hosts: {}",
        names.join(", ")
    )
}

pub fn start(client: &Client, args: StartArgs, output: Output) -> Result<u8> {
    let host = match &args.host {
        Some(wanted) => host_id(client, wanted)?,
        None => "local".to_string(),
    };
    let folder = match args.folder {
        _ if args.chat => PathBuf::new(),
        // the server reads the path: ~ is the home folder there, and a
        // folder it does not have is refused
        Some(folder) if host != "local" => {
            let path = format!("/api/v1/hosts/{}/folders", segment(&host));
            let listed = client.get(&path, &[("path", folder.to_string_lossy().into_owned())])?;
            PathBuf::from(text(&listed["path"]))
        }
        Some(folder) => crate::full_path(&folder)?,
        None => std::env::current_dir().context("reading the current folder")?,
    };
    let (cols, rows) = terminal_size().unwrap_or((120, 40));
    let mut body = json!({
        "host": host,
        "agent": args.agent,
        "folder": folder.to_string_lossy(),
        "args": args.args,
        "cols": cols,
        "rows": rows,
    });
    if args.chat {
        body["chat"] = json!(true);
        body["folder"] = Value::Null;
    }
    if let Some(task) = args.task {
        body["task"] = json!(task);
    }
    // an agent that starts another is its parent
    if let Some(parent) = crate::sessions::acting_session() {
        body["parent"] = parent;
    }
    if let Some(handle) = &args.handle {
        body["handle"] = json!(handle);
        if args.private {
            body["handle_private"] = json!(true);
        }
    }
    let started = client.post("/api/v1/runs", Some(&body))?;
    let session = (
        text(&started["session"]["agent"]).to_string(),
        text(&started["session"]["id"]).to_string(),
    );
    if let Some(name) = &args.name {
        client.patch(
            &format!(
                "/api/v1/sessions/{}/{}",
                segment(&session.0),
                segment(&session.1)
            ),
            &json!({ "name": name }),
        )?;
    }
    if args.wait {
        if output.markdown {
            println!("{}", started_md("Started", &started));
        }
        // a session can be idle before its first prompt
        let after = [("after_turn", "0".to_string())];
        let run = text(&started["run"]["id"]);
        let waited =
            crate::sessions::wait_for(client, (&session.0, &session.1), run, &args.until, &after)?;
        return match waited {
            Some(thread) => {
                let mut both = started.clone();
                both["thread"] = thread;
                output.data(&both, |both| crate::sessions::show_md(&both["thread"]));
                Ok(0)
            }
            None => Ok(crate::EXIT_TIMEOUT),
        };
    }
    if args.attach {
        let run = started["run"]["id"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        return crate::attach_to(client, run);
    }
    output.data(&started, |started| started_md("Started", started));
    Ok(0)
}

pub fn resume(client: &Client, args: ResumeArgs, output: Output) -> Result<u8> {
    let (agent, id) = crate::sessions::resolve_own(client, &args.target)?;
    let (cols, rows) = terminal_size().unwrap_or((120, 40));
    let mut body = json!({"cols": cols, "rows": rows});
    if let Some(folder) = &args.folder {
        body["folder"] = json!(crate::full_path(folder)?.to_string_lossy());
    }
    let path = format!(
        "/api/v1/sessions/{}/{}/resume",
        segment(&agent),
        segment(&id)
    );
    let mut resumed = client.post(&path, Some(&body))?;
    // the handle names the resumed session as it named the stopped one
    if crate::sessions::is_handle(&args.target) {
        resumed["handle"] = json!(args.target);
    }
    let message = match &args.task {
        Some(task) => crate::sessions::post_message(client, (&agent, &id), task)?["id"].as_i64(),
        None => None,
    };
    if args.wait {
        if output.markdown {
            println!("{}", started_md("Resumed", &resumed));
        }
        let waited = crate::sessions::wait_for_message(
            client,
            (&agent, &id),
            &args.target,
            &args.until,
            message,
        )?;
        return match waited {
            Some(thread) => {
                resumed["thread"] = thread;
                output.data(&resumed, |both| crate::sessions::show_md(&both["thread"]));
                Ok(0)
            }
            None => Ok(crate::EXIT_TIMEOUT),
        };
    }
    if args.attach {
        return crate::attach_to(client, text(&resumed["run"]["id"]).to_string());
    }
    output.data(&resumed, |resumed| started_md("Resumed", resumed));
    Ok(0)
}

pub fn agents(client: &Client, args: AgentsArgs, output: Output) -> Result<u8> {
    let query = if args.refresh {
        vec![("fresh", "true".to_string())]
    } else {
        vec![]
    };
    let mut agents = client.get("/api/v1/agents/startable", &query)?;
    if let Some(list) = agents["agents"].as_array_mut() {
        list.retain(|agent| agent["connected"] == true);
    }
    output.data(&agents, agents_md);
    Ok(0)
}

pub fn runs(client: &Client, args: RunsArgs, output: Output) -> Result<u8> {
    let mut query = Vec::new();
    if args.live {
        query.push(("state", "live".to_string()));
    }
    if args.mine {
        let me = crate::sessions::acting_session_path(
            "pinrail runs --mine lists the runs an agent's session started",
        )?;
        query.push(("children_of", me));
        if args.all {
            query.push(("all", "true".to_string()));
        }
    }
    let runs = client.get("/api/v1/runs", &query)?;
    output.data(&runs, if args.mine { mine_md } else { runs_md });
    Ok(0)
}

pub fn stop(client: &Client, args: StopArgs, output: Output) -> Result<u8> {
    let args = StopArgs {
        run: crate::sessions::resolve_run(client, &args.run)?,
        ..args
    };
    let mut body = json!({"force": args.force});
    // the session whose agent stops it, which its parent's thread shows
    if let Some(by) = crate::sessions::acting_session() {
        body["by"] = by;
    }
    client.post(
        &format!("/api/v1/runs/{}/stop", segment(&args.run)),
        Some(&body),
    )?;
    let stopping = json!({"run": args.run, "stopping": true});
    output.data(&stopping, |v| {
        format!(
            "Stopping {}. The run ends when its agent has exited.\n",
            v["run"].as_str().unwrap_or_default()
        )
    });
    Ok(0)
}

/// How often `output --wait-for` reads the run's output.
const OUTPUT_EVERY: std::time::Duration = std::time::Duration::from_millis(500);

pub fn output(client: &Client, args: OutputArgs, output: Output) -> Result<u8> {
    let args = OutputArgs {
        run: crate::sessions::resolve_run(client, &args.run)?,
        ..args
    };
    let run = segment(&args.run);
    let read = || -> Result<String> {
        let answer = client.get(
            &format!("/api/v1/runs/{run}/output"),
            &[("lines", args.lines.to_string())],
        )?;
        Ok(text(&answer["text"]).to_string())
    };
    let print = |shown: &str| {
        output.data(&json!({"run": args.run, "text": shown}), |v| {
            let shown = text(&v["text"]);
            if shown.is_empty() || shown.ends_with('\n') {
                shown.to_string()
            } else {
                format!("{shown}\n")
            }
        });
    };
    let Some(wanted) = &args.wait_for else {
        print(&read()?);
        return Ok(0);
    };
    let until = std::time::Instant::now() + std::time::Duration::from_secs(args.timeout);
    loop {
        let shown = read()?;
        if shown.contains(wanted.as_str()) {
            print(&shown);
            return Ok(0);
        }
        let ended = !client.get(&format!("/api/v1/runs/{run}"), &[])?["ended_at"].is_null();
        if ended {
            // the run may have shown the text after the read above: its
            // last output says
            let last = read()?;
            print(&last);
            if last.contains(wanted.as_str()) {
                return Ok(0);
            }
            anyhow::bail!("run {} ended without showing {wanted:?}", args.run);
        }
        if std::time::Instant::now() >= until {
            print(&shown);
            eprintln!(
                "pinrail: run {} did not show {wanted:?} within {} seconds",
                args.run, args.timeout
            );
            return Ok(crate::EXIT_TIMEOUT);
        }
        std::thread::sleep(OUTPUT_EVERY);
    }
}

pub fn host(client: &Client, args: HostArgs, pretty: bool) -> Result<u8> {
    match args.command {
        HostCommand::Status => {
            let host = client.get("/api/v1/hosts/local", &[])?;
            // JSON whatever the output asked for, since it is for diagnosis
            let _ = pretty;
            crate::out::print_json(&host, true);
        }
    }
    Ok(0)
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

/// One run, on a line: its id, state, agent, folder, server and session.
fn run_line(run: &Value) -> String {
    let session = match &run["session"] {
        Value::Null => String::new(),
        session => format!(" · session {}", text(&session["id"])),
    };
    let server = on_server(run);
    let ended = match &run["end_reason"] {
        Value::Null => String::new(),
        reason => format!(" ({})", text(reason)),
    };
    format!(
        "- {} · {}{} · {} · {}{}{}\n",
        text(&run["id"]),
        text(&run["state"]),
        ended,
        text(&run["agent"]),
        text(&run["folder"]),
        server,
        session
    )
}

/// What `start` or `resume` did, said with `verb`, and how to reach the
/// agent next.
fn started_md(verb: &str, started: &Value) -> String {
    let run = &started["run"];
    let mut md = format!(
        "{verb} {} in {}: {}\n",
        text(&run["agent"]),
        text(&run["folder"]),
        text(&run["id"])
    );
    if let Value::Object(session) = &started["session"] {
        md.push_str(&format!("Session: {}\n", text(&session["id"])));
    }
    let id = text(&run["id"]);
    // the handle names it everywhere but in attach
    let run = started["handle"].as_str().unwrap_or(id);
    if let Some(handle) = started["handle"].as_str() {
        md.push_str(&format!("Handle: {handle}\n"));
    }
    md.push_str(&format!(
        "Wait for it with: pinrail session wait {run}\n\
         Send it a message with: pinrail send {run} \"<message>\"\n\
         Attach to it with: pinrail attach {id}\n"
    ));
    md
}

/// One agent a line: the name `start` takes, its own name, and its
/// version, or whether it is installed.
fn agents_md(agents: &Value) -> String {
    let rows = agents["agents"].as_array().cloned().unwrap_or_default();
    if rows.is_empty() {
        return "No agent is connected to Pinrail. Connect one in Settings › Agents.\n".to_string();
    }
    rows.iter()
        .map(|agent| {
            let version = match (agent["installed"].as_bool(), agent["version"].as_str()) {
                (Some(true), Some(version)) => version,
                (Some(true), None) => "installed",
                _ => "not installed",
            };
            format!(
                "- {} · {} · {}\n",
                text(&agent["id"]),
                text(&agent["name"]),
                version
            )
        })
        .collect()
}

/// The host the run is on, as ` on build-box`; empty for this computer.
fn on_server(run: &Value) -> String {
    // a core older than this command gives no name
    match (text(&run["host"]), text(&run["host_name"])) {
        ("" | "local", _) => String::new(),
        (id, "") => format!(" on {id}"),
        (_, name) => format!(" on {name}"),
    }
}

/// The sessions this agent's session started, each with its latest run.
fn mine_md(runs: &Value) -> String {
    let rows = runs["runs"].as_array().cloned().unwrap_or_default();
    if rows.is_empty() {
        return "No runs.\n".to_string();
    }
    rows.iter()
        .map(|run| {
            crate::sessions::child_md(
                &run["session"],
                run["handle"].as_str(),
                &format!("{}{}", text(&run["id"]), on_server(run)),
            )
        })
        .collect()
}

fn runs_md(runs: &Value) -> String {
    let rows = runs["runs"].as_array().cloned().unwrap_or_default();
    if rows.is_empty() {
        return "No runs.\n".to_string();
    }
    rows.iter().map(run_line).collect()
}
