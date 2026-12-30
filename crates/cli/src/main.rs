//! `pinrail`: the CLI agents call. It talks HTTP to the running server and
//! does nothing itself. Markdown on stdout by default and JSON with --json,
//! diagnostics on stderr, and meaningful exit codes, which [`EXITS`] lists
//! for the help and the docs alike.

mod api;
mod ask;
mod attach;
mod attachments;
mod briefs;
mod browser;
mod describe;
#[cfg(feature = "docs")]
mod docs;
mod feedback;
mod groups;
mod hook;
mod items;
mod md;
mod origin;
mod out;
mod runs;
mod scaffold;
mod server;
mod sessions;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::{Duration, Instant};

use anyhow::{Context, Result};
use clap::{Args, FromArgMatches, Parser, Subcommand, ValueEnum};
use serde_json::{Value, json};

use api::{ApiError, Client, InstallRequest};
use pinrail_runtime::detect as agent;

pub const EXIT_ERROR: u8 = 1;
pub const EXIT_REFUSED: u8 = 2;
pub const EXIT_CLOSED: u8 = 3;
pub const EXIT_TIMEOUT: u8 = 4;
/// The person said no, and stop; the reason, if any, is in the envelope.
pub const EXIT_DISCARDED: u8 = 5;

/// Every way a command ends, in the order a reader looks them up: the one
/// list the help and the docs' CLI reference print.
pub const EXITS: &[(u8, &str)] = &[
    (
        0,
        "Done. For `wait` and `submit --wait`, the review was decided.",
    ),
    (
        EXIT_ERROR,
        "Error: bad arguments, the app could not be reached, a file could not be read or written, or the app failed on its side. `wait` and `submit --wait` keep waiting through an error inside the app until it answers again.",
    ),
    (
        EXIT_REFUSED,
        "The app refused the request, for example a payload the plugin's schema rejects, or a folder that `plugins check` would not install. Why is on stderr.",
    ),
    (
        EXIT_CLOSED,
        "The review was withdrawn by the agent, or expired, before anyone decided.",
    ),
    (
        EXIT_TIMEOUT,
        "`--timeout` ran out. The review is still pending, the session is in none of the states that `session wait` waits for, or the text that `output --wait-for` or `browser console --wait-for` waits for has not shown.",
    ),
    (
        EXIT_DISCARDED,
        "The person discarded the review: stop the work it was gating, and do not ask again.",
    ),
];

/// The limit on waiting that PINRAIL_TIMEOUT sets, in seconds, when set.
fn timeout_from_env() -> Result<Option<u64>> {
    let Ok(value) = std::env::var("PINRAIL_TIMEOUT") else {
        return Ok(None);
    };
    match value.trim().parse() {
        Ok(seconds) => Ok(Some(seconds)),
        Err(_) => anyhow::bail!(
            "PINRAIL_TIMEOUT must be a whole number of seconds, such as 600, not {value:?}"
        ),
    }
}

/// The limit on waiting: --timeout, else PINRAIL_TIMEOUT, else none (0).
fn wait_limit(timeout: Option<u64>) -> Result<u64> {
    Ok(match timeout {
        Some(seconds) => seconds,
        None => timeout_from_env()?.unwrap_or(0),
    })
}

/// The exit codes as the help lists them: plain text, without the
/// markdown code marks the docs keep.
fn exit_codes() -> String {
    let mut text = String::from("Exit codes:");
    for (code, meaning) in EXITS {
        text.push_str(&format!("\n  {code}  {}", meaning.replace('`', "")));
    }
    text
}

#[derive(Parser)]
#[command(
    name = "pinrail",
    version,
    about,
    long_about = None
)]
struct Cli {
    /// The server's URL [default: PINRAIL_URL, then the address in the running server's server.json, then http://127.0.0.1:4747]
    #[arg(long, global = true, env = "PINRAIL_URL", hide = true)]
    url: Option<String>,

    /// Indent the JSON output. Requires --json
    #[arg(long, global = true, requires = "json", hide = true)]
    pretty: bool,

    /// Print JSON instead of Markdown, for a script or tool that processes
    /// the result. PINRAIL_JSON=1 sets this for a whole session
    #[arg(long, global = true, env = "PINRAIL_JSON", value_parser = clap::builder::BoolishValueParser::new(), hide = true)]
    json: bool,

    /// Also report each step on stderr, such as the origin read from git,
    /// the server started, the files uploaded and where files were written
    #[arg(short, long, global = true, env = "PINRAIL_VERBOSE", value_parser = clap::builder::BoolishValueParser::new(), hide = true)]
    verbose: bool,

    #[command(subcommand)]
    command: Command,
}

/// How results are printed: markdown by default, for an agent reading
/// them; JSON with --json, as the API gives them.
#[derive(Clone, Copy)]
struct Output {
    pretty: bool,
    markdown: bool,
    /// Markdown as `pinrail ask` prints it: only the answers
    answers: bool,
}

impl Output {
    /// JSON with --json; otherwise the markdown `render` makes of it.
    fn data(&self, value: &serde_json::Value, render: impl FnOnce(&serde_json::Value) -> String) {
        if self.markdown {
            print!("{}", out::terminal_safe(&render(value)));
        } else {
            out::print_json(value, self.pretty);
        }
    }

    fn review(&self, client: &Client, review: &serde_json::Value) -> Result<()> {
        if self.markdown && self.answers {
            // questions that were not answered say why on stderr
            if review["status"] == "decided" {
                print!("{}", out::terminal_safe(&ask::answers(review)));
            }
            return Ok(());
        }
        if self.markdown
            && let Some(id) = review["id"].as_str()
        {
            match client.review_markdown(id) {
                Ok(markdown) => println!("{}", out::terminal_safe(markdown.trim_end())),
                // the review is already here: the exit code must still say
                // how it ended, so print what it holds
                Err(err) => {
                    eprintln!(
                        "pinrail: the review's markdown is unavailable ({err:#}); printing it as it came"
                    );
                    println!(
                        "Review {id}: {}",
                        review["status"].as_str().unwrap_or("unknown")
                    );
                    if !review["decision"]["data"].is_null() {
                        println!(
                            "\nDecision:\n\n```json\n{}\n```",
                            serde_json::to_string_pretty(&review["decision"]["data"])?
                        );
                    }
                }
            }
            // a review still waiting: how to wait on it
            if review["status"] == "pending" {
                println!("\nWait for the decision: pinrail wait {id}");
            }
        } else {
            out::print_json(review, self.pretty);
        }
        Ok(())
    }
}

#[derive(Subcommand)]
enum Command {
    /// Ask the person one or more short questions, wait for the answers and
    /// print them
    ///
    /// Each question is followed by its own options, up to the next --ask:
    ///
    ///     pinrail ask "Deploy to staging or production?" \
    ///       --choice staging --choice production --recommend staging \
    ///       --ask "Keep the old endpoint for a release?" --yes-no \
    ///       --ask "What should the new endpoint be called?"
    ///
    /// The questions are independent: the person answers them in any order,
    /// and can leave some unanswered. Ask a question that depends on another
    /// answer with another pinrail ask, once you have that answer. The
    /// person can also add a note to each answer, or answer a question with
    /// choices in their own words.
    ///
    /// The command prints the answers: with one question, only the answer;
    /// with several, each under its question; then the person's comment on
    /// them all, if they wrote one. With --json, it prints the whole review,
    /// with the answers in decision.data.answers and the comment in
    /// agent_note.
    #[command(verbatim_doc_comment)]
    Ask(ask::AskArgs),
    /// Say what the agent is doing in its session, and receive the person's
    /// messages
    ///
    /// A status is one line, shown in the session's thread in the app.
    ///
    ///     pinrail status --start "Add rate limiting to the public API"
    ///     pinrail status "Running the end-to-end suite"
    ///     pinrail status --note --file summary.md
    ///     pinrail status --done "Pushed the fix"
    ///
    /// The app keeps every status, so the thread shows what the agent did
    /// between its questions and reviews. --start says the agent starts a
    /// new stage of work, and names it: the newest stage started is the
    /// session's title in the app. --done says the agent has finished, and its text is then
    /// optional. A status after it says the agent is working again.
    ///
    /// --note sends a note instead: a message in Markdown that tells the
    /// person something, such as a summary of a stage, and asks nothing.
    /// --attach sends files with it, as for submit.
    /// It shows in the thread and changes nothing else: it is not the
    /// latest status, and it neither starts nor ends a stage.
    ///
    /// The person can send the agent messages from the thread, and other
    /// agents can with pinrail send. Each status prints the messages
    /// waiting for the agent, oldest first, with who sent each one, and
    /// each message is printed once.
    ///
    /// The command finds the agent and its session as submit does, and
    /// does not wait. It prints the stage the agent last reported, or that
    /// no stage is open, followed by any waiting messages.
    #[command(verbatim_doc_comment)]
    Status(StatusArgs),
    /// Report a problem with Pinrail, or an idea for it, to the Pinrail team
    ///
    /// The person reads the report in the app, and can edit it before they
    /// send it to the Pinrail team, or not send it. They may have chosen to
    /// have reports sent without asking, or to turn them off.
    ///
    ///     pinrail feedback "pinrail ask --context @FILE fails in a subfolder" \
    ///       --message "Run from src/, it says the file does not exist."
    ///     pinrail feedback "Let items list filter by label" --kind idea --file idea.md
    ///
    /// Report a problem with Pinrail itself, never with the person's
    /// project: a command that fails in a way its error does not explain, an
    /// option you needed that is missing, or help that turns out to be
    /// wrong. Say what you ran, what you expected and what happened, and
    /// leave out the person's code, secrets and private data.
    ///
    /// The command does not wait for the person. It prints one line, which
    /// says whether the report waits for the person, was sent, or is off.
    #[command(verbatim_doc_comment)]
    Feedback(feedback::FeedbackArgs),
    /// Report what an agent's hook says about its session to the app
    ///
    /// The hooks Pinrail installs in an agent run this command, with the
    /// hook's JSON on stdin; there is no need to run it yourself. It prints
    /// nothing, always exits 0, never starts the server, and gives up after
    /// one second, so it never slows the agent down.
    #[command(verbatim_doc_comment)]
    Hook(hook::HookArgs),
    /// Submit a review, and with --wait, wait for the decision and print it
    ///
    /// The options build the review: the plugin, --title, and the payload
    /// from --data. Alternatively, give the whole request as one JSON file
    /// with --request, in the form the API takes:
    ///
    ///     {
    ///       "plugin": "list",
    ///       "title": "Sentry triage",
    ///       "origin": {"repo": "acme"},
    ///       "payload": {"groups": []}
    ///     }
    ///
    /// The keys are plugin, title, payload, origin, revises, expires_at and
    /// requested_by. Options override the file's keys, and
    /// --data replaces its payload, so you can send a new round with the
    /// same file, --revises and the id of the earlier round. You can leave
    /// out the plugin argument when the file names one.
    ///
    /// To send files with the payload, use --attach, for a plugin that
    /// accepts files (pinrail plugins shows which plugins do). The payload
    /// refers to each file as {"$attachment": "<name>"}. The name is the
    /// file's own name, or the name given after =:
    ///
    ///     pinrail submit model --data models.json \
    ///       --attach out/pivot.glb --attach out/v2.glb=column.glb
    ///
    /// In a --request file, list the files under "attachments", such as
    /// {"pivot.glb": "out/pivot.glb"}, with paths relative to the file. An
    /// entry can also be {"path": …, "media_type": …}, as in a plugin's
    /// fixtures, so you can send a fixture unchanged. Pinrail checks the
    /// submission before it uploads anything, and it does not upload a file
    /// that the app already has.
    #[command(verbatim_doc_comment)]
    #[command(after_help = exit_codes())]
    Submit(SubmitArgs),
    /// Add, take, change and close work items: tasks recorded in Pinrail,
    /// with sub-items and dependencies
    ///
    /// A work item belongs to a repository, which numbers it under a prefix:
    /// its key, such as PIN-42. Inside the repository's git checkout, the
    /// number alone names it too.
    ///
    ///     pinrail items next --claim
    ///     pinrail items show PIN-42
    ///     pinrail items done PIN-42 --comment "Loader in core/src/themes.rs"
    ///
    /// Find items with the list's filters, or search for what they are
    /// about, open and closed, before adding one:
    ///
    ///     pinrail items list --ready
    ///     pinrail items list --parent PIN-40 --tree
    ///     pinrail items show --brief PIN-41 PIN-42
    ///     pinrail items search "theme loader" "load themes at start"
    ///
    /// While a session holds one item, the reviews and questions it sends
    /// belong to it. A session that holds several names the ones each is
    /// for with --item, or sends it for none with --no-item.
    #[command(verbatim_doc_comment)]
    Items(items::ItemsArgs),
    /// Start an agent in Pinrail's terminal host, and print its run and
    /// session
    ///
    ///     pinrail start claude-code --task "Fix the login redirect"
    ///     pinrail start codex --folder ~/code/app -- --model gpt-5
    ///     pinrail start claude-code --task "Fix the flaky test" --name "Flaky test" --wait
    ///     pinrail start codex --task "Add the tests" --handle tests
    ///     pinrail start claude-code --host build --folder '~/code/app'
    ///
    /// The agent keeps running when this command ends, and when the app
    /// quits. Like runs, output, stop and host status, this command acts as you:
    /// it needs the setting /runtime/cli_control on, as its error says.
    #[command(verbatim_doc_comment)]
    Start(runs::StartArgs),
    /// Resume a stopped session in Pinrail's terminal host, as Resume in
    /// the app does, and print its new run
    ///
    ///     pinrail resume review-codex
    ///     pinrail resume ses_01J… --task "Review the fixes" --wait
    ///     pinrail resume codex/ses_01J… --folder ~/code/app
    ///
    /// The session keeps its handle, its thread and the agent's
    /// conversation. Messages sent to it while it was stopped are
    /// delivered once it runs. Like start, this command acts as you.
    #[command(verbatim_doc_comment)]
    Resume(runs::ResumeArgs),
    /// Attach this terminal to an agent Pinrail started
    ///
    ///     pinrail attach run_01J…
    ///     pinrail attach claude-code/6f1c2a4e-…
    ///
    /// The agent's screen is drawn in this terminal, and you watch until you
    /// press a key, which takes control: your keys then go to the agent, and
    /// its terminal takes this one's size. Ctrl-\ then d detaches; the
    /// agent keeps running. Like start, this command acts as you.
    #[command(verbatim_doc_comment)]
    Attach(attach::AttachArgs),
    /// List the agents connected to Pinrail that it can start, with their
    /// versions
    ///
    ///     pinrail agents
    ///     pinrail agents --refresh
    ///
    /// Each line gives the name that start takes, such as claude-code, the
    /// agent's name and its version, or whether it is installed. The agents
    /// connected in Settings › Agents are listed.
    #[command(verbatim_doc_comment)]
    Agents(runs::AgentsArgs),
    /// List the agents Pinrail started, latest first
    Runs(runs::RunsArgs),
    /// List the agents' sessions that Pinrail knows about, latest first,
    /// with their state and what each last reported
    Sessions(sessions::SessionsArgs),
    /// Read one session, by a run it is in, its id, or its agent and id
    ///
    ///     pinrail session show run_01J…
    ///     pinrail session show ses_01J…
    #[command(verbatim_doc_comment)]
    Session(sessions::SessionArgs),
    /// Send a session a message, as you do from its thread
    ///
    ///     pinrail send run_01J… "Now add the tests"
    ///     pinrail send ses_01J… - < follow-up.md
    ///     pinrail send codex/ses_01J… "Run the full suite" --wait
    ///     pinrail send tests "Run the full suite"
    ///     pinrail send --to api,web "The API moved to port 4000"
    ///     pinrail send --mine "Finish your task, then pause"
    ///
    /// The message is typed into the agent's terminal once the agent is
    /// idle, or handed to it with its next pinrail status. With --wait, the
    /// command then waits as session wait does, once the agent has
    /// received the message. Like start, this command acts as you.
    ///
    /// The command prints the message's number, and whether the agent
    /// received it or why it waits. pinrail message reads that again later.
    ///
    /// With --to or --mine, each session gets the message, and the command
    /// prints how it went for each. It exits with 1 when one did not get it.
    #[command(verbatim_doc_comment)]
    Send(sessions::SendArgs),
    /// Show the state of a message sent with pinrail send, or withdraw it
    ///
    ///     pinrail message show 1575
    ///     pinrail message withdraw 1575
    ///
    /// pinrail send prints the message's number. A message that the agent
    /// has received cannot be withdrawn, and an agent can withdraw only
    /// what its own session sent.
    #[command(verbatim_doc_comment)]
    Message(sessions::MessageArgs),
    /// Read the browser tabs that the person shared with this session
    ///
    /// The person shares a tab from the Pinrail extension's side panel in
    /// their browser. The agent of the session it is shared with can then
    /// read the page:
    ///
    ///     pinrail browser tabs
    ///     pinrail browser console --level error
    ///     pinrail browser network --failed
    ///     pinrail browser request r_12 --headers --body
    ///     pinrail browser storage
    ///     pinrail browser dom "form.settings"
    ///     pinrail browser styles "button.save" --property color,display
    ///     pinrail browser source "button.save"
    ///     pinrail browser a11y "form.settings"
    ///     pinrail browser screenshot "button.save" --out save.png
    ///     pinrail browser wait --text "Saved"
    ///     pinrail browser reload --wait
    ///     pinrail browser click "button.save"
    ///     pinrail browser type "input#email" "alex@example.com" --clear
    ///
    /// By default the commands only read the page; when the person allows
    /// actions on the tab, they can also click, type, press keys, select,
    /// upload, drag, answer dialogs, navigate and run JavaScript. They find
    /// the agent and its session as status does, and a session reads only
    /// the tabs shared with it. When no tab is shared, ask the person to
    /// share one.
    #[command(verbatim_doc_comment)]
    Browser(browser::BrowserArgs),
    /// Print the last lines an agent's terminal showed
    ///
    ///     pinrail output run_01J…
    ///     pinrail output run_01J… --lines 100
    ///     pinrail output run_01J… --wait-for "test result" --timeout 300
    ///
    /// A long line that the terminal wrapped is printed as one line. An
    /// agent that breaks its lines itself keeps those breaks.
    ///
    /// With --wait-for, the command waits until the output contains the
    /// text. It exits with 4 when --timeout runs out, and with 1 when the
    /// agent has exited without showing the text. Like start, this command
    /// acts as you.
    #[command(verbatim_doc_comment)]
    Output(runs::OutputArgs),
    /// Stop an agent Pinrail started
    Stop(runs::StopArgs),
    /// Archive a session, as Archive in the app does
    ///
    ///     pinrail archive review-codex
    ///     pinrail archive ses_01J…
    ///
    /// The session leaves the sidebar and the Sessions page, and Pinrail
    /// stops its agent. The sessions it started are archived too. Nothing is
    /// deleted, and unarchive brings the session back. An agent can archive
    /// only the sessions it started. Like start, this command acts as you.
    #[command(verbatim_doc_comment)]
    Archive(sessions::ArchiveArgs),
    /// Bring an archived session back to the sidebar and the Sessions page
    ///
    ///     pinrail unarchive review-codex
    ///
    /// Its agent stays stopped until you resume the session. The sessions
    /// it started stay archived. An agent can unarchive only the sessions it
    /// started. Like start, this command acts as you.
    #[command(verbatim_doc_comment)]
    Unarchive(sessions::ArchiveArgs),
    /// The terminal host that runs the agents
    Host(runs::HostArgs),
    /// Wait until a review ends, then print its decision as Markdown, or the
    /// whole review as JSON with --json
    #[command(after_help = exit_codes())]
    Wait(WaitArgs),
    /// Print a review as Markdown, or the whole review as JSON with --json,
    /// including its payload and decision
    Show {
        /// The review's id
        id: String,
        /// Print only the review's status, the data of its decision and the
        /// person's note, as JSON
        #[arg(long)]
        decision: bool,
    },
    /// List every round of a review, oldest first, without payloads
    Rounds {
        /// The review's id
        id: String,
    },
    /// Print a review's event log
    Events {
        /// The review's id
        id: String,
    },
    /// List reviews, newest first, without payloads
    ///
    /// By default, the command lists only pending reviews and, in a git
    /// checkout, only those of its project. The project is named the way
    /// submit names it: the remote's owner/name, or the folder's name when
    /// there is no remote. Outside a git checkout, the command lists the
    /// pending reviews of every project. Use --status and --repo to choose
    /// other reviews, and --all to list every review.
    ///
    /// An agent that started other agents lists what they are waiting for
    /// with --mine, which leaves out the person's other sessions.
    List(ListArgs),
    /// Record a decision from a test or a tool
    ///
    /// An agent never decides a review that it submitted. Only the person
    /// does. The app records that the decision was made with pinrail decide,
    /// by the agent the command runs under, if any, and in which agent
    /// session, and shows this with the decision.
    Decide(DecideArgs),
    /// Withdraw a pending review. A command that is waiting on it exits with 3
    ///
    /// A review that has already ended, such as one the person decided in
    /// the meantime, is not withdrawn: the command prints how it ended and
    /// exits with 0.
    Withdraw {
        /// The review's id
        id: String,
        /// Why the review is no longer needed
        #[arg(long)]
        reason: Option<String>,
    },
    /// Discard a pending review
    ///
    /// This does what discarding does in the app. A command that is waiting
    /// on the review exits with 5 and tells the agent to stop. An agent never
    /// discards a review that it submitted. The app records that the review
    /// was discarded with pinrail discard, as it does for pinrail decide.
    Discard {
        /// The review's id
        id: String,
        /// The reason, which the agent receives
        #[arg(long)]
        reason: Option<String>,
        /// Who discards the review [default: the agent the command runs
        /// under, if any]
        #[arg(long)]
        by: Option<String>,
    },
    /// List the installed plugins and when to use each one
    ///
    /// The listing includes each plugin's install record and settings.
    /// `pinrail plugins describe <name>` shows one plugin in full.
    Plugins(PluginsArgs),
    /// List the files a review carries, or save one of them
    #[command(subcommand)]
    Attachments(AttachmentsCommand),
    /// Write every review as a JSON file in a directory
    Export {
        /// The directory to write to. It is created if it does not exist
        dir: PathBuf,
    },
    /// Start the server if it is not running, and print its URL
    Serve,
    /// Print the briefs on using Pinrail as an agent
    ///
    /// Without a path, the command prints the main brief, which is
    /// Pinrail's agent skill, and a menu of the other briefs. With a path,
    /// such as `pinrail docs building`, it prints that brief.
    Docs {
        /// The brief to print, as the menu names it [default: the main brief]
        path: Option<String>,
        /// Print the path and subject of every brief, as a tree
        #[arg(long, conflicts_with = "path")]
        tree: bool,
    },
    /// Open a review in the app, or its preview in a browser with --browser
    ///
    /// The command opens the link pinrail://reviews/<id> with the system's
    /// default handler, which passes it to the Pinrail app, and the app
    /// shows the review. The command prints the address it opened. An id
    /// that the app does not have is refused with exit code 2, and nothing
    /// opens.
    ///
    /// --browser opens <server>/preview/reviews/<id> instead. The preview
    /// shows the review in the plugin's view, served by the running app to
    /// this computer only. Use it to try a view while you build a plugin.
    /// Its hand-over button checks the decision against the plugin's schema
    /// and shows it, but decides nothing. Only the person decides, in the
    /// app.
    Open {
        /// The review's id
        id: String,
        /// Open the preview in the default browser, to try a view while building a plugin
        #[arg(long)]
        browser: bool,
    },
}

#[derive(Args)]
struct SubmitArgs {
    /// The plugin that defines this kind of review, such as review
    #[arg(required_unless_present = "request")]
    plugin: Option<String>,
    /// The title the inbox shows for the review
    #[arg(long, required_unless_present_any = ["request", "sample"])]
    title: Option<String>,
    /// The whole request as JSON, given inline, as a file path, or as - for
    /// stdin. Other options override its keys
    #[arg(long, value_name = "JSON|FILE|-")]
    request: Option<String>,
    /// Where the review comes from, as comma-separated key=value pairs. The
    /// keys are repo (the project, as owner/name), ref (a branch or pull
    /// request), workflow and run_id (what asked for the review), and url (a
    /// link back, which may contain commas). In a git checkout, repo defaults
    /// to the remote, and ref defaults to the branch when the repo is the
    /// checkout's own. For example: repo=acme/api,ref=42,url=…
    #[arg(long, value_parser = origin::parse)]
    origin: Option<BTreeMap<String, String>>,
    /// The payload as JSON, given inline, as a file path, or as - for stdin
    #[arg(long, value_name = "JSON|FILE|-")]
    data: Option<String>,
    /// A file to send with the payload. The payload refers to it as
    /// {"$attachment": "<name>"}, where the name is the file's own name
    /// unless another name follows =. Repeat the option for more files
    #[arg(long = "attach", value_name = "PATH[=NAME]", value_parser = attachments::parse_flag)]
    attachments: Vec<(String, PathBuf)>,
    /// The id of the review that this one is a new round of
    #[arg(long)]
    revises: Option<String>,
    /// The time after which the review expires, as an ISO 8601 timestamp
    #[arg(long)]
    expires_at: Option<String>,
    /// Who is asking, shown on the review as its requester, with the
    /// agent's icon when the app knows the agent [default: the coding agent
    /// the command runs under, detected from the variables it sets
    /// (claude-code, codex, cursor, antigravity, grok, opencode, pi,
    /// goose, amp, copilot, kiro, augment, cline, hermes-agent, kimi), or else
    /// pinrail-cli]
    #[arg(long, env = "PINRAIL_REQUESTED_BY")]
    requested_by: Option<String>,
    /// Send one of the plugin's sample reviews, which show what the plugin
    /// looks like, instead of a payload: the one named, or else its first.
    /// --title and --origin still apply
    #[arg(long, value_name = "NAME", num_args = 0..=1, default_missing_value = "", conflicts_with_all = ["request", "data", "attachments", "revises", "expires_at", "dry_run"])]
    sample: Option<String>,
    /// Wait until the review ends, whether or not it is decided (see wait)
    #[arg(long)]
    wait: bool,
    /// Run every check on the submission without creating a review. The
    /// command exits with 0 if the review would be accepted, and with 2 and
    /// the violations if not
    #[arg(long, conflicts_with = "wait")]
    dry_run: bool,
    /// With --wait, stop waiting after this many seconds and exit with 4. 0
    /// waits indefinitely. PINRAIL_TIMEOUT sets this for every wait
    #[arg(long, requires = "wait")]
    timeout: Option<u64>,
    /// With --wait, also write decision.data to this file as JSON once the
    /// review is decided. pinrail show <id> shows the decision at any time
    #[arg(long, value_name = "FILE", requires = "wait")]
    decision_out: Option<PathBuf>,
    /// The work item this is for, by its key or its number in the
    /// checkout. Repeat it for several [default: the item the session
    /// holds; a session holding several must name them, or pass --no-item]
    #[arg(long, value_name = "ITEM")]
    item: Vec<String>,
    /// It is for none of the work items the session holds
    #[arg(long, conflicts_with = "item")]
    no_item: bool,
    /// Do not start the server when it is not running
    #[arg(long)]
    no_start: bool,
}

#[derive(Args)]
struct WaitArgs {
    /// The review's id
    id: String,
    #[command(flatten)]
    opts: WaitOpts,
}

#[derive(Args, Clone)]
struct WaitOpts {
    /// Stop waiting after this many seconds and exit with 4. 0 waits
    /// indefinitely. PINRAIL_TIMEOUT sets this for every wait
    #[arg(long)]
    timeout: Option<u64>,
    /// Also write decision.data to this file as JSON once the review is
    /// decided. pinrail show <id> shows the decision at any time
    #[arg(long, value_name = "FILE")]
    decision_out: Option<PathBuf>,
}

#[derive(Args)]
struct ListArgs {
    /// The status to list: pending, decided, withdrawn, discarded or expired.
    /// Separate several with commas [default: pending, unless --all]
    #[arg(long)]
    status: Option<String>,
    /// The project, as the origin's repo. Use - for reviews that name no
    /// project [default: the git checkout's project, unless --all]
    #[arg(long)]
    repo: Option<String>,
    /// The workflow that asked for the review, as the origin's workflow
    #[arg(long)]
    workflow: Option<String>,
    /// The branch, pull request or other ref, as the origin's ref
    #[arg(long = "ref")]
    reference: Option<String>,
    /// The run that asked for the review, as the origin's run_id
    #[arg(long)]
    run_id: Option<String>,
    /// List only reviews of this plugin
    #[arg(long)]
    plugin: Option<String>,
    /// Words that must all appear in the title, payload, plugin, requester,
    /// origin or the name of the person who decided
    #[arg(long = "search", value_name = "WORDS")]
    q: Option<String>,
    /// List only reviews older than this id
    #[arg(long)]
    cursor: Option<String>,
    /// The most reviews to list. Use --cursor to list the next page
    #[arg(long)]
    limit: Option<u32>,
    /// List only the reviews and questions of this work item, by its key
    #[arg(long, value_name = "ITEM")]
    item: Option<String>,
    /// List only the reviews and questions of the agents that this agent's
    /// session started, in every project unless --repo names one
    #[arg(long)]
    mine: bool,
    /// List every review, of any status and project unless --status or
    /// --repo limits them, and every page unless --limit caps the number
    #[arg(long)]
    all: bool,
    /// Include rounds that a later round revises
    #[arg(long)]
    include_revised: bool,
}

#[derive(Args)]
struct DecideArgs {
    /// The review's id
    id: String,
    /// The decision as JSON, given inline, as a file path, or as - for stdin
    #[arg(long, value_name = "JSON|FILE|-")]
    data: String,
    /// A note to the agent that requested the review
    #[arg(long)]
    note: Option<String>,
}

#[derive(Subcommand)]
enum AttachmentsCommand {
    /// List the files a review carries, with their names, sizes, media types
    /// and hashes
    List {
        /// The review's id
        id: String,
    },
    /// Save a file that a review carries
    Get {
        /// The review's id
        id: String,
        /// The file's name on the review
        name: String,
        /// The path to write the file to, or - for stdout [default: the
        /// file's name, in the current directory]
        #[arg(short, long, value_name = "PATH|-")]
        output: Option<String>,
        /// Replace an existing file
        #[arg(long)]
        force: bool,
    },
}

#[derive(Args)]
struct PluginsArgs {
    #[command(subcommand)]
    command: Option<PluginsCommand>,
}

#[derive(Subcommand)]
enum PluginsCommand {
    /// Install an official plugin by name, or a plugin from a folder or a zip
    ///
    /// An official plugin, such as `list`, is installed from the plugins the
    /// app carries, at the newest version it has. A name is taken as a folder
    /// when a folder of that name exists here. Installing again, from the
    /// same place or another, replaces the installed plugin: this is how a
    /// plugin is upgraded.
    Install {
        /// An official plugin's name, such as `list`, or a plugin's folder, or
        /// a zip of it
        source: String,
        /// Serve the folder directly instead of copying it, while you develop
        /// the plugin
        #[arg(long)]
        link: bool,
        /// Let the plugin's skill reach your connected agents. Without it, the
        /// skill waits until you turn it on in Settings › Plugins in the app
        #[arg(long)]
        allow_skill: bool,
    },
    /// Remove an installed plugin. The versions that existing reviews render
    /// with are kept
    Remove {
        /// The plugin's name
        name: String,
    },
    /// Print a plugin's skill: how to build a payload for it
    ///
    /// A plugin can ship a skill for the agents that ask with it, such as how
    /// to derive its payload from the work. This prints its SKILL.md, or
    /// another file of the skill that SKILL.md names, such as a reference.
    /// `pinrail plugins` says which plugins have one. A copied plugin's skill
    /// is printed once the person allowed it.
    Skill {
        /// The plugin's name
        name: String,
        /// A file of the skill, such as references/payload.md; SKILL.md
        /// when none is given
        file: Option<String>,
    },
    /// Show what an agent needs to submit a review with a plugin
    ///
    /// The description includes the payload schema, an example payload and
    /// the files the plugin accepts. With --json, it also includes the
    /// decision schema. `pinrail plugins` lists the plugins and says when to
    /// use each one.
    #[command(alias = "show")]
    Describe {
        /// The plugin's name
        name: String,
        /// Print only the payload's JSON schema, for a tool that checks or
        /// builds payloads
        #[arg(long, group = "part")]
        payload_schema: bool,
        /// Print only the example payload, as a starting point for your own
        #[arg(long, group = "part")]
        example: bool,
        /// Print only the decision's JSON schema, which describes
        /// decision.data, for processing the decision with --json. Without
        /// --json, the decision is printed as Markdown
        #[arg(long, group = "part")]
        decision_schema: bool,
    },
    /// Create a new plugin
    ///
    /// The new folder contains a manifest, schemas, a sample review, a view,
    /// and the SDK's types. The plain template's view needs no build. The
    /// typescript template, or ts, and the react template write the view in
    /// src/, which npm run build turns into view/. --playwright adds a
    /// first test of the view, run with Playwright under the SDK's harness.
    /// --link installs the plugin as a link right away, which needs a view,
    /// so it takes the plain template only.
    New {
        /// The plugin's name, which starts with a lowercase letter followed by
        /// letters, digits, _ or -
        name: String,
        /// The folder to write the plugin to [default: ./<name>]
        #[arg(long)]
        dir: Option<PathBuf>,
        /// How the view is written
        #[arg(long, value_enum, default_value = "plain")]
        template: scaffold::Template,
        /// Add a first test of the view, with package.json and Playwright's
        /// configuration
        #[arg(long)]
        playwright: bool,
        /// Where the tests' package.json takes the SDK package from, such as
        /// file:../sdk [default: the release of this version]
        #[arg(long, hide = true)]
        sdk: Option<String>,
        /// Install the plugin as a link after writing it, so the app serves the
        /// folder directly
        #[arg(long)]
        link: bool,
    },
    /// Print one of the plugin SDK's JSON Schemas
    ///
    /// The manifest's schema, which every plugin's manifest.json is checked
    /// against, or the attachment schema, which a payload schema copies to
    /// describe a field that names an attached file. They are the schemas
    /// this command was built with, and need no app.
    Schema {
        /// Which schema to print
        #[arg(value_enum, default_value = "manifest")]
        which: SdkSchema,
    },
    /// Check a plugin folder without installing it
    ///
    /// The command reports why the app would refuse the folder, and each
    /// feature the app would drop. It also checks the plugin's recorded
    /// decisions, fixtures/<name>.decided.json: their payload and decision
    /// must pass the plugin's schemas, and when <name>.decided.md is beside
    /// one, the Markdown the app renders from it must equal that file. It
    /// exits with 0 if the app would accept the plugin and every recorded
    /// decision checks out, and with 2 if not.
    Check {
        /// The plugin's folder
        #[arg(default_value = ".")]
        dir: PathBuf,
        /// The release before this one, as a folder: also report what this
        /// release's schemas no longer accept of what that one took, which
        /// semantic versioning allows only in a version that announces it
        #[arg(long, value_name = "DIR")]
        since: Option<PathBuf>,
        /// Write each recorded decision's <name>.decided.md from what the app
        /// renders, creating it if it is missing, before comparing. Review the
        /// difference before you commit it
        #[arg(long)]
        update_fixtures: bool,
    },
}

/// The SDK's JSON Schemas that `plugins schema` prints.
#[derive(Clone, Copy, Debug, ValueEnum)]
enum SdkSchema {
    /// The schema of a plugin's manifest.json
    Manifest,
    /// The schema of a reference to an attached file in a payload
    Attachment,
}

/// What a submit or a wait exits with: what an agent acts on.
/// The CLI as clap parses it. The flags every command takes are hidden
/// where they are defined, so no command's help repeats them, as git's
/// don't; the root's help lists them once, from their definitions.
fn command() -> clap::Command {
    let root = <Cli as clap::CommandFactory>::command();
    let mut listed = String::from("Every command takes:\n");
    for arg in root.get_arguments().filter(|a| a.is_global_set()) {
        let long = arg.get_long().map(|l| format!("--{l}")).unwrap_or_default();
        let name = match arg.get_short() {
            Some(short) => format!("-{short}, {long}"),
            None => format!("    {long}"),
        };
        let value = if arg.get_action().takes_values() {
            format!(" <{}>", arg.get_id().as_str().to_uppercase())
        } else {
            String::new()
        };
        let mut help = arg.get_help().map(ToString::to_string).unwrap_or_default();
        if let Some(env) = arg.get_env() {
            help.push_str(&format!(" [env: {}]", env.to_string_lossy()));
        }
        listed.push_str(&format!("  {name}{value}\n          {help}\n"));
    }
    // every command's help names them too, since an agent reads only the
    // help of the command it runs
    let globals: Vec<String> = root
        .get_arguments()
        .filter(|a| a.is_global_set())
        .filter_map(|a| a.get_long().map(|l| format!("--{l}")))
        .collect();
    let footer = format!(
        "Every command also takes {} (see pinrail --help).",
        globals.join(", ")
    );
    with_footer(root, &footer).after_help(format!(
        "{listed}\n{}\n\nHow to use Pinrail as an agent: pinrail docs",
        exit_codes()
    ))
}

/// Adds `footer` to the help of every command under `command`, after any
/// help of its own.
fn with_footer(mut command: clap::Command, footer: &str) -> clap::Command {
    let names: Vec<String> = command
        .get_subcommands()
        .map(|s| s.get_name().to_string())
        .collect();
    for name in names {
        command = command.mut_subcommand(name, |sub| {
            let text = match sub.get_after_help() {
                Some(own) => format!("{own}\n\n{footer}"),
                None => footer.to_string(),
            };
            with_footer(sub, footer).after_help(text)
        });
    }
    command
}

/// Lets a closed pipe end pinrail, as it ends other command-line tools,
/// when the program reading its output stops, such as `head`. Rust ignores
/// SIGPIPE, so the next write fails instead, and a failed `print!` panics.
///
/// One call, which Rust has no safe API for. It restores the signal's
/// default disposition before any other thread exists.
#[cfg(unix)]
#[allow(unsafe_code)]
fn end_on_closed_pipe() {
    // SAFETY: see above
    unsafe {
        libc::signal(libc::SIGPIPE, libc::SIG_DFL);
    }
}

/// Ends pinrail quietly when the program reading its output stops, as
/// `end_on_closed_pipe` does on Unix. Windows has no SIGPIPE: the write
/// fails with ERROR_NO_DATA (232) or ERROR_BROKEN_PIPE (109), and the failed
/// `print!` panics, so the panic for those errors exits without a message.
#[cfg(windows)]
fn end_on_closed_pipe() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let message = info.payload_as_str().unwrap_or("");
        let closed = message.starts_with("failed printing to std")
            && (message.ends_with("(os error 232)") || message.ends_with("(os error 109)"));
        if closed {
            std::process::exit(1);
        }
        default(info);
    }));
}

/// An unknown argument that agents often pass for another, with a tip for
/// the right one in place of clap's own, which suggests a similar name or
/// passing the argument as a value.
fn guessed_option(err: clap::Error, args: &[String]) -> clap::Error {
    use clap::error::{ContextKind, ContextValue, ErrorKind};
    if err.kind() != ErrorKind::UnknownArgument {
        return err;
    }
    let Some(ContextValue::String(invalid)) = err.get(ContextKind::InvalidArg) else {
        return err;
    };
    let words: Vec<&str> = args
        .iter()
        .map(String::as_str)
        .filter(|a| !a.starts_with('-'))
        .take(2)
        .collect();
    // clap names a short-looking argument by its start, such as `- `
    let at = args.iter().position(|a| a.starts_with(invalid.as_str()));
    let after = |i: usize| at.and_then(|at| args.get(at + i)).map(String::as_str);
    let before = at
        .and_then(|at| at.checked_sub(1))
        .and_then(|i| args.get(i))
        .map(String::as_str);
    let tip = match (words.as_slice(), invalid.as_str()) {
        (["items", ..], "--note") => "say what was done with --comment".to_string(),
        (["ask", ..], "--context-file") => format!(
            "read the context from a file with --context @{}",
            after(1).unwrap_or("FILE")
        ),
        (["items", "add"], "--title") => format!(
            "the title is the first argument, as in pinrail items add \"{}\"",
            after(1).unwrap_or("Title")
        ),
        (["status", ..], "--item" | "--no-item") => format!(
            "status takes no item: claim the item with pinrail items claim {}",
            after(1).filter(|_| invalid == "--item").unwrap_or("KEY")
        ),
        (["ask", ..], _) if before == Some("--context") => format!(
            "pass a context that starts with - as --context=\"{}\", or from a file with \
             --context @FILE",
            after(0).unwrap_or_default()
        ),
        _ => return err,
    };
    let mut fresh = clap::Error::new(ErrorKind::UnknownArgument).with_cmd(&command());
    fresh.insert(
        ContextKind::InvalidArg,
        ContextValue::String(invalid.clone()),
    );
    fresh.insert(
        ContextKind::Suggested,
        ContextValue::StyledStrs(vec![tip.into()]),
    );
    if let Some(usage) = err.get(ContextKind::Usage) {
        fresh.insert(ContextKind::Usage, usage.clone());
    }
    fresh
}

fn main() -> ExitCode {
    end_on_closed_pipe();
    // the docs' CLI reference, from this definition; only in a docs build
    #[cfg(feature = "docs")]
    if std::env::args().nth(1).as_deref() == Some("--markdown-help") {
        print!(
            "{}",
            docs::render(&<Cli as clap::CommandFactory>::command())
        );
        return ExitCode::SUCCESS;
    }
    let parsed = command().try_get_matches().and_then(|matches| {
        if let Some(name) = matches.subcommand_name() {
            api::set_caller(name, agent::detect().as_deref());
        }
        let mut cli = Cli::from_arg_matches(&matches)?;
        // which question each of ask's options follows
        if let (Command::Ask(args), Some(("ask", sub))) = (&mut cli.command, matches.subcommand()) {
            args.place(sub);
        }
        Ok(cli)
    });
    let cli = match parsed {
        Ok(cli) => cli,
        // help and version are answers; anything else is bad arguments,
        // exit 1 as the exit codes say, not clap's 2, which means refused
        Err(err) => {
            let args: Vec<String> = std::env::args().skip(1).collect();
            let err = guessed_option(err, &args);
            let _ = err.print();
            return ExitCode::from(if err.use_stderr() { EXIT_ERROR } else { 0 });
        }
    };
    let json = cli.json;
    out::set_verbose(cli.verbose);
    match run(cli) {
        Ok(code) => ExitCode::from(code),
        Err(err) => {
            if let Some(api) = err.downcast_ref::<ApiError>() {
                // a refusal is the request's to fix; a server error is not
                let code = if api.status >= 500 {
                    EXIT_ERROR
                } else {
                    EXIT_REFUSED
                };
                if json {
                    out::error_json(&api.body, api.hint.as_deref(), code);
                } else {
                    eprint!("{}", out::terminal_safe(&md::refusal(&api.body)));
                    if let Some(hint) = &api.hint {
                        eprintln!("{hint}");
                    }
                }
                ExitCode::from(code)
            } else {
                if json {
                    let message = format!("{err:#}");
                    out::error_json(
                        &json!({ "error": "cli", "message": message }),
                        None,
                        EXIT_ERROR,
                    );
                } else {
                    eprintln!("pinrail: {}", out::terminal_safe(&format!("{err:#}")));
                }
                ExitCode::from(EXIT_ERROR)
            }
        }
    }
}

fn run(cli: Cli) -> Result<u8> {
    let pretty = cli.pretty;
    let output = Output {
        pretty,
        markdown: !cli.json,
        answers: false,
    };

    if let Command::Serve = cli.command {
        let info = server::ensure_running(cli.url.as_deref())?;
        output.data(&info, md::server);
        return Ok(0);
    }

    // the SDK's schemas are in the command itself, printed as they are
    if let Command::Plugins(PluginsArgs {
        command: Some(PluginsCommand::Schema { which }),
    }) = &cli.command
    {
        let text = match which {
            SdkSchema::Manifest => include_str!("../../../sdk/schemas/manifest.schema.json"),
            SdkSchema::Attachment => include_str!("../../../sdk/schemas/attachment.schema.json"),
        };
        print!("{}", text.trim_end());
        println!();
        return Ok(0);
    }

    // a new plugin is written here; only --link needs the app
    if let Command::Plugins(PluginsArgs {
        command:
            Some(PluginsCommand::New {
                name,
                dir,
                template,
                playwright,
                sdk,
                link,
            }),
    }) = &cli.command
    {
        let dir = dir.clone().unwrap_or_else(|| PathBuf::from(name));
        // a view with a build has nothing for the app to serve yet
        if *link && template.builds() {
            anyhow::bail!(
                "--link needs a view, and this template builds its view from src/: \
                 write the plugin without --link, run npm install and npm run build \
                 in it, then pinrail plugins install <dir> --link"
            );
        }
        scaffold::write(
            name,
            &dir,
            &scaffold::Options {
                template: *template,
                playwright: *playwright,
                sdk: sdk.as_deref(),
            },
        )?;
        // the folder as it was named, for the prompt a person pastes
        let given = dir.display().to_string();
        let dir = full_path(&dir)?;
        if *link {
            let base = server::resolve_url(cli.url.as_deref(), true)?;
            Client::new(&base).plugins_install(&InstallRequest {
                source: &dir.to_string_lossy(),
                link: true,
            })?;
        }
        // what comes next, for whoever ran it, most often an agent
        let mut next = vec![format!(
            "Make the plugin in {given} what is needed: the decision schema first, around the action you will take on the answer, then the payload schema, the samples and the view, kept in step."
        )];
        if template.builds() {
            next.push(format!(
                "npm install, then npm run build in {given}, which writes view/ from src/. npm run watch rebuilds it on every change."
            ));
        }
        if *playwright {
            // a template with a build has npm install in its own step
            let install = if template.builds() {
                "npm install".to_string()
            } else {
                format!("npm install in {given}")
            };
            next.push(format!(
                "{install}, then npx playwright install chromium once, for the browser the tests run in. npm test runs the tests in {given}/tests."
            ));
        }
        next.push(format!("pinrail plugins check {given}"));
        if !*link {
            next.push(format!(
                "pinrail plugins install {given} --link, so the app serves it live."
            ));
        }
        next.push(format!(
            "pinrail submit {name} --sample, a real review in the person's inbox, then pinrail open <id> --browser, the preview: the view in a browser, whose hand-over checks the decision. pinrail withdraw <id> when done."
        ));
        let written = json!({
            "name": name,
            "dir": dir.to_string_lossy(),
            "template": template.to_possible_value().map(|v| v.get_name().to_string()),
            "playwright": playwright,
            "linked": link,
            "next": next,
            "docs": "pinrail docs building",
        });
        output.data(&written, md::scaffolded);
        return Ok(0);
    }

    // the briefs are in the command itself: no server needed
    if let Command::Docs { path, tree } = &cli.command {
        if *tree {
            print!("{}", briefs::tree());
            return Ok(0);
        }
        let Some(brief) = briefs::find(path.as_deref()) else {
            anyhow::bail!("{}", briefs::not_found(path.as_deref().unwrap_or_default()));
        };
        if cli.json {
            out::print_json(&briefs::to_json(&brief), pretty);
        } else {
            print!("{}", briefs::render(&brief));
        }
        return Ok(0);
    }

    if let Command::Hook(args) = &cli.command {
        hook::run(args, cli.url.as_deref());
        return Ok(0);
    }

    let auto_start = match &cli.command {
        Command::Submit(args) => !args.no_start,
        Command::Ask(args) => !args.no_start,
        Command::Status(args) => !args.no_start,
        Command::Feedback(args) => !args.no_start,
        Command::Items(_) => true,
        Command::Plugins(args) => {
            matches!(
                args.command,
                None | Some(PluginsCommand::Describe { .. } | PluginsCommand::Skill { .. })
            )
        }
        _ => false,
    };
    let base = server::resolve_url(cli.url.as_deref(), auto_start)?;
    let client = Client::new(&base);

    match cli.command {
        Command::Submit(args) => submit(&client, args, output),
        Command::Ask(args) => ask(
            &client,
            args,
            Output {
                answers: true,
                ..output
            },
        ),
        Command::Status(args) => status(&client, args, output),
        Command::Feedback(args) => {
            let by = requester(args.requested_by.as_deref());
            feedback::run(&client, args, by, agent::session())
        }
        Command::Items(args) => items::run(&client, args, output),
        Command::Start(args) => runs::start(&runs::as_person(client)?, args, output),
        Command::Resume(args) => runs::resume(&runs::as_person(client)?, args, output),
        Command::Attach(args) => {
            let client = runs::as_person(client)?;
            let ended = attach::run(&client, &args)?;
            println!("{ended}");
            Ok(0)
        }
        Command::Agents(args) => runs::agents(&client, args, output),
        Command::Runs(args) => runs::runs(&runs::as_person(client)?, args, output),
        Command::Sessions(args) => sessions::sessions(&client, args, output),
        Command::Session(args) => sessions::session(&client, args, output),
        Command::Send(args) => sessions::send(&runs::as_person(client)?, args, output),
        Command::Message(args) => sessions::message(client, args, output),
        Command::Browser(args) => browser::run(&client, args, output),
        Command::Output(args) => runs::output(&runs::as_person(client)?, args, output),
        Command::Stop(args) => runs::stop(&runs::as_person(client)?, args, output),
        Command::Archive(args) => sessions::archive(&runs::as_person(client)?, &args, true, output),
        Command::Unarchive(args) => {
            sessions::archive(&runs::as_person(client)?, &args, false, output)
        }
        Command::Host(args) => runs::host(&runs::as_person(client)?, args, pretty),
        Command::Wait(args) => wait(&client, &args.id, &args.opts, false, output),
        Command::Show { id, decision } => {
            let review = client.get_review(&id)?;
            if decision {
                let shown = json!({
                    "status": review["status"],
                    "data": review["decision"]["data"],
                    "note": review["agent_note"],
                });
                println!("{}", serde_json::to_string_pretty(&shown)?);
                return Ok(0);
            }
            output.review(&client, &review)?;
            Ok(0)
        }
        Command::Attachments(AttachmentsCommand::List { id }) => {
            let review = client.get_review(&id)?;
            output.data(&review["attachments"], md::attachments);
            Ok(0)
        }
        Command::Attachments(AttachmentsCommand::Get {
            id,
            name,
            output: to,
            force,
        }) => {
            let to = to.unwrap_or_else(|| name.clone());
            // a folder takes the file under its own name
            let to = if to != "-" && Path::new(&to).is_dir() {
                let own = Path::new(&name)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| name.clone());
                Path::new(&to).join(own).display().to_string()
            } else {
                to
            };
            let size = if to == "-" {
                client.download_attachment(&id, &name, &mut std::io::stdout().lock())?
            } else {
                let path = PathBuf::from(&to);
                anyhow::ensure!(
                    force || !path.exists(),
                    "{to} is already there; --force replaces it"
                );
                // written beside, then moved: a failed download leaves nothing half there
                let partial = path.with_file_name(format!(
                    ".{}.part",
                    path.file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default()
                ));
                let mut file = std::fs::File::create(&partial)
                    .with_context(|| format!("writing {}", partial.display()))?;
                let result = client.download_attachment(&id, &name, &mut file);
                drop(file);
                match result {
                    Ok(size) => {
                        // without --force, a file that appeared meanwhile
                        // is kept: a link fails where one is there already
                        let placed = if force {
                            std::fs::rename(&partial, &path)
                        } else {
                            std::fs::hard_link(&partial, &path)
                                .and_then(|()| std::fs::remove_file(&partial))
                        };
                        if let Err(error) = placed {
                            let _ = std::fs::remove_file(&partial);
                            return Err(anyhow::Error::new(error).context(format!("writing {to}")));
                        }
                        size
                    }
                    Err(e) => {
                        let _ = std::fs::remove_file(&partial);
                        return Err(e);
                    }
                }
            };
            if to != "-" {
                eprintln!(
                    "pinrail: saved {name} to {to} ({})",
                    attachments::human(size)
                );
            }
            Ok(0)
        }
        Command::Rounds { id } => {
            output.data(&client.rounds(&id)?, md::rounds);
            Ok(0)
        }
        Command::Events { id } => {
            output.data(&client.events(&id)?, md::events);
            Ok(0)
        }
        Command::List(args) => {
            // what an agent means by "the reviews": the pending ones of the
            // project it works in; --all for every one
            let status = args
                .status
                .clone()
                .or_else(|| (!args.all).then(|| "pending".into()));
            let repo = args
                .repo
                .clone()
                .or_else(|| (!args.all && !args.mine).then(origin::repo).flatten());
            let children_of = if args.mine {
                Some(sessions::acting_session_path(
                    "pinrail list --mine lists the reviews of the agents an agent's session started",
                )?)
            } else {
                None
            };
            let scope = md::Scope {
                mine: args.mine,
                status: status.clone(),
                repo: repo.clone(),
                narrowed: !args.all
                    && (args.status.is_none() || (args.repo.is_none() && repo.is_some())),
            };
            let mut query: Vec<(&str, String)> = Vec::new();
            for (k, v) in [
                ("status", status),
                ("repo", repo),
                ("workflow", args.workflow),
                ("ref", args.reference),
                ("run_id", args.run_id),
                ("plugin", args.plugin),
                ("q", args.q),
                ("item", args.item),
                ("children_of", children_of),
                ("cursor", args.cursor),
                ("limit", args.limit.map(|n| n.to_string())),
            ] {
                if let Some(v) = v {
                    query.push((k, v));
                }
            }
            if args.include_revised {
                query.push(("include_revised", "true".into()));
            }
            // only the reviews array; md::listing shows the paging
            let mut listing = client.list(&query)?;
            if !args.all || args.limit.is_some() {
                output.data(&listing["reviews"], |rows| {
                    md::listing(rows, &listing, &scope)
                });
                return Ok(0);
            }
            let mut reviews = Vec::new();
            loop {
                if let Some(page) = listing["reviews"].as_array_mut() {
                    reviews.append(page);
                }
                match listing["next_cursor"].as_str() {
                    Some(next) if listing["has_more"] == true => {
                        let next = next.to_string();
                        query.retain(|(k, _)| *k != "cursor");
                        query.push(("cursor", next));
                        listing = client.list(&query)?;
                    }
                    _ => break,
                }
            }
            let all = Value::Array(reviews);
            output.data(&all, |rows| {
                md::listing(
                    rows,
                    &json!({ "total": rows.as_array().map_or(0, Vec::len) }),
                    &scope,
                )
            });
            Ok(0)
        }
        Command::Decide(args) => {
            let data = read_json_arg(&args.data)?;
            let review =
                client.decide(&args.id, data, args.note, agent::detect(), agent::session())?;
            output.review(&client, &review)?;
            Ok(0)
        }
        Command::Withdraw { id, reason } => {
            let review = match client.withdraw(&id, reason, agent::detect(), agent::session()) {
                Ok(review) => review,
                // decided or ended meanwhile, such as by the person in the
                // app: there is nothing to withdraw, and the agent needs to
                // know how it ended
                Err(err)
                    if err
                        .downcast_ref::<ApiError>()
                        .is_some_and(|a| a.body["error"] == "not_pending") =>
                {
                    let review = client.get_review(&id)?;
                    eprintln!(
                        "pinrail: review {id} was already {}, so it is not withdrawn",
                        review["status"].as_str().unwrap_or("ended")
                    );
                    review
                }
                Err(err) => return Err(err),
            };
            output.review(&client, &review)?;
            Ok(0)
        }
        Command::Discard { id, reason, by } => {
            output.review(
                &client,
                &client.discard(&id, reason, by.or_else(agent::detect), agent::session())?,
            )?;
            Ok(0)
        }
        Command::Plugins(PluginsArgs {
            command:
                Some(PluginsCommand::Check {
                    dir,
                    since,
                    update_fixtures,
                }),
        }) => {
            let dir = full_path(&dir)
                .with_context(|| format!("{} is not a folder here", dir.display()))?;
            // the format's own check, the one the app loads plugins with
            let mut verdict = pinrail_format::Plugin::check(&dir);
            if let Some(since) = since {
                let since = full_path(&since)
                    .with_context(|| format!("{} is not a folder here", since.display()))?;
                verdict["since"] = pinrail_format::compat::since(&since, &dir);
            }
            let fixtures = pinrail_format::fixtures::check(&dir, update_fixtures);
            let fixtures_wrong = fixtures["problems"]
                .as_array()
                .is_some_and(|p| !p.is_empty());
            if fixtures["checked"] != 0 {
                verdict["fixtures"] = fixtures;
            }
            // a break that the version does not announce
            let breaks_line = verdict["since"]["claims_compatible"] == true
                && verdict["since"]["breaks"]
                    .as_array()
                    .is_some_and(|b| !b.is_empty());
            if output.markdown {
                print!(
                    "{}",
                    out::terminal_safe(&describe::verdict(&verdict, &dir.display().to_string()))
                );
            } else {
                out::print_json(&verdict, pretty);
                for w in verdict["warnings"].as_array().into_iter().flatten() {
                    eprintln!(
                        "pinrail: {} dropped: {}",
                        out::terminal_safe(w["key"].as_str().unwrap_or_default()),
                        out::terminal_safe(w["message"].as_str().unwrap_or_default())
                    );
                }
                for p in verdict["problems"].as_array().into_iter().flatten() {
                    eprintln!(
                        "pinrail: refused: {}",
                        out::terminal_safe(p["message"].as_str().unwrap_or_default())
                    );
                }
                for f in verdict["fixtures"]["problems"]
                    .as_array()
                    .into_iter()
                    .flatten()
                {
                    eprintln!(
                        "pinrail: fixture {}: {}",
                        out::terminal_safe(f["file"].as_str().unwrap_or_default()),
                        out::terminal_safe(f["message"].as_str().unwrap_or_default())
                    );
                }
                if breaks_line {
                    for b in verdict["since"]["breaks"].as_array().into_iter().flatten() {
                        eprintln!(
                            "pinrail: breaks {}: {}: {}",
                            out::terminal_safe(
                                verdict["since"]["previous"].as_str().unwrap_or_default()
                            ),
                            out::terminal_safe(b["path"].as_str().unwrap_or_default()),
                            out::terminal_safe(b["message"].as_str().unwrap_or_default())
                        );
                    }
                }
            }
            Ok(
                if verdict["usable"] == true && !breaks_line && !fixtures_wrong {
                    0
                } else {
                    EXIT_REFUSED
                },
            )
        }
        Command::Plugins(PluginsArgs {
            command: Some(PluginsCommand::Skill { name, file }),
        }) => {
            let skill = client
                .plugins_skill(&name, file.as_deref())
                .map_err(|err| unusable(&client, &name, err))?;
            output.data(&skill, |skill| {
                skill["text"].as_str().unwrap_or_default().to_string()
            });
            Ok(0)
        }
        Command::Plugins(PluginsArgs {
            command:
                Some(PluginsCommand::Describe {
                    name,
                    payload_schema,
                    example,
                    decision_schema,
                }),
        }) => {
            let described = client
                .plugins_describe(&name)
                .map_err(|err| unusable(&client, &name, err))?;
            // the plugin itself, not a list of one
            let shown = described["plugins"][0].clone();
            // one part alone: JSON whichever way it is printed
            let part = [
                (payload_schema, "payload_schema"),
                (example, "example"),
                (decision_schema, "decision_schema"),
            ]
            .into_iter()
            .find_map(|(asked, key)| asked.then_some(key));
            if let Some(key) = part {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&shown[key]).unwrap_or_default()
                );
                return Ok(0);
            }
            output.data(&shown, describe::markdown);
            Ok(0)
        }
        Command::Plugins(args) => {
            let value = match args.command {
                None if output.markdown => {
                    print!(
                        "{}",
                        out::terminal_safe(&describe::listing(&client.plugins()?))
                    );
                    return Ok(0);
                }
                None => client.plugins()?,
                Some(PluginsCommand::Install {
                    source,
                    link,
                    allow_skill,
                }) => {
                    // a folder or a zip that exists is sent as its full
                    // path, `..` resolved, the way the app records and shows it
                    let mut installed = match full_path(Path::new(&source)) {
                        Ok(p) if p.is_dir() || p.is_file() => {
                            client.plugins_install(&InstallRequest {
                                source: &p.to_string_lossy(),
                                link,
                            })?
                        }
                        _ if !link && is_official_id(&source) => {
                            client.plugins_install_official(&source)?
                        }
                        _ => client.plugins_install(&InstallRequest {
                            source: &source,
                            link,
                        })?,
                    };
                    if allow_skill && let Some(name) = installed["name"].as_str() {
                        let row = client.plugins_allow_skill(name, true)?;
                        installed["install"] = row["install"].clone();
                    }
                    installed
                }
                Some(PluginsCommand::Remove { name }) => client.plugins_remove(&name)?,
                Some(
                    PluginsCommand::Describe { .. }
                    | PluginsCommand::Skill { .. }
                    | PluginsCommand::Check { .. }
                    | PluginsCommand::New { .. }
                    | PluginsCommand::Schema { .. },
                ) => {
                    unreachable!()
                }
            };
            output.data(&value, md::plugins_result);
            Ok(0)
        }
        Command::Export { dir } => {
            let count = out::export(&client, &dir)?;
            eprintln!("pinrail: {count} reviews written to {}", dir.display());
            Ok(0)
        }
        Command::Open { id, browser } => {
            // a review the app does not have is refused here, not opened
            client.get_review(&id)?;
            let url = if browser {
                format!("{base}/preview/reviews/{id}")
            } else {
                format!("pinrail://reviews/{id}")
            };
            server::open_browser(&url)?;
            output.data(&json!({ "url": url }), |_| format!("{url}\n"));
            Ok(0)
        }
        Command::Serve | Command::Docs { .. } | Command::Hook(_) => unreachable!(),
    }
}

fn submit(client: &Client, args: SubmitArgs, output: Output) -> Result<u8> {
    if args.wait {
        // refused before the review is sent, rather than once it waits
        wait_limit(args.timeout)?;
    }
    if args.request.as_deref() == Some("-") && args.data.as_deref() == Some("-") {
        anyhow::bail!("--request and --data cannot both read stdin");
    }
    if let Some(which) = &args.sample {
        let plugin = args
            .plugin
            .as_deref()
            .context("--sample needs the plugin")?;
        let mut body = json!({});
        if !which.is_empty() {
            body["sample"] = json!(which);
        }
        if let Some(title) = &args.title {
            body["title"] = json!(title);
        }
        if let Some(origin) = &args.origin {
            body["origin"] = json!(origin);
        }
        origin::drop_unknown(&mut body);
        origin::fill_from_git(&mut body);
        body["requested_by"] = json!(requester(args.requested_by.as_deref()));
        with_session(&mut body);
        let review = client.sample(plugin, &body)?;
        return submitted(client, review, &args, output);
    }
    let mut body = match &args.request {
        Some(spec) => match read_json_arg(spec)? {
            Value::Object(map) => Value::Object(map),
            _ => anyhow::bail!("{spec} must hold a JSON object, the request"),
        },
        None => json!({}),
    };
    if let Some(plugin) = &args.plugin {
        body["plugin"] = json!(plugin);
    }
    if let Some(title) = &args.title {
        body["title"] = json!(title);
    }
    if let Some(spec) = &args.data {
        body["payload"] = read_json_arg(spec)?;
    } else if body.get("payload").is_none() {
        body["payload"] = json!({});
    }
    if args.requested_by.is_some() || body.get("requested_by").is_none() {
        body["requested_by"] = json!(requester(args.requested_by.as_deref()));
    }
    with_session(&mut body);
    if let Some(origin) = &args.origin {
        body["origin"] = json!(origin);
    }
    origin::drop_unknown(&mut body);
    origin::fill_from_git(&mut body);
    if let Some(id) = &args.revises {
        body["revises"] = json!(id);
    }
    for_items(&mut body, &args.item, args.no_item);
    if let Some(at) = &args.expires_at {
        body["expires_at"] = json!(at);
    }

    // the files: the request's map of name to path, then the flags
    let request_dir = match args.request.as_deref() {
        Some(spec) if spec != "-" && !is_inline_json(spec) => std::path::Path::new(spec)
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_default(),
        _ => PathBuf::new(),
    };
    let listed = body.as_object_mut().and_then(|m| m.remove("attachments"));
    let files = attachments::read(&attachments::collect(
        listed.as_ref(),
        &request_dir,
        &args.attachments,
    )?)?;
    if !files.is_empty() {
        body["attachments"] = attachments::declare(&files);
        // checked before anything is uploaded, so a submission that would be
        // refused does not move a byte
        if !args.dry_run {
            client.validate(&body).map_err(|e| schema_hint(e, &body))?;
            attachments::upload(client, &files)?;
        }
    }

    if args.dry_run {
        let answer = client.validate(&body).map_err(|e| schema_hint(e, &body))?;
        output.data(&answer, md::valid);
        return Ok(0);
    }
    let review = client.submit(&body).map_err(|e| schema_hint(e, &body))?;
    submitted(client, review, &args, output)
}

/// A plugin describe could not find: when it is installed but broken, says
/// so and why, and how to see what to fix, rather than that it is not there.
fn unusable(client: &Client, name: &str, err: anyhow::Error) -> anyhow::Error {
    if !err
        .downcast_ref::<ApiError>()
        .is_some_and(|a| a.status == 404)
    {
        return err;
    }
    let listed = client.plugins().ok();
    let Some(plugin) = listed
        .as_ref()
        .and_then(|l| l["plugins"].as_array())
        .and_then(|rows| {
            rows.iter()
                .find(|p| p["name"] == name && p["error"].is_string())
        })
    else {
        return not_installed(err);
    };
    ApiError {
        status: 409,
        body: json!({
            "error": "unusable",
            "message": format!("plugin {name} is installed but can't be used: {}", plugin["error"].as_str().unwrap_or_default()),
            "violations": [],
        }),
        hint: plugin["path"]
            .as_str()
            .map(|path| format!("What to fix: pinrail plugins check {path}")),
    }
    .into()
}

/// A plugin that is not installed: the next step is the list of those that are.
fn not_installed(err: anyhow::Error) -> anyhow::Error {
    match err.downcast::<ApiError>() {
        Ok(mut api) => {
            api.hint = Some(INSTALLED_HINT.into());
            api.into()
        }
        Err(err) => err,
    }
}

/// A question refused for a context too long, with how to send the rest.
fn context_hint(err: anyhow::Error) -> anyhow::Error {
    let mut api = match err.downcast::<ApiError>() {
        Ok(api) => api,
        Err(err) => return err,
    };
    // the CLI sends a context as text, so only its length can be refused
    let too_long = api.body["violations"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|v| v["path"].as_str().is_some_and(|p| p.ends_with("/context")));
    if too_long {
        api.hint = Some(
            "Shorten the context, or write the rest to a file and add it with --attach.".into(),
        );
    }
    api.into()
}

/// A payload the plugin refused, with where to read the shape it takes.
fn schema_hint(err: anyhow::Error, body: &Value) -> anyhow::Error {
    let Some(plugin) = body["plugin"].as_str() else {
        return err;
    };
    let mut api = match err.downcast::<ApiError>() {
        Ok(api) => api,
        Err(err) => return err,
    };
    let violations = api.body["violations"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let at = |prefix: &str| {
        violations
            .iter()
            .any(|v| v["path"].as_str().is_some_and(|p| p.starts_with(prefix)))
    };
    if at("/plugin") {
        api.hint = Some(INSTALLED_HINT.into());
    } else if at("/payload") {
        api.hint = Some(format!(
            "The payload it takes: pinrail plugins describe {plugin}"
        ));
    }
    api.into()
}

/// Attaches this terminal to a run that was just started.
pub(crate) fn attach_to(client: &api::Client, run: String) -> Result<u8> {
    let ended = attach::run(client, &attach::AttachArgs::of(run))?;
    println!("{ended}");
    Ok(0)
}

/// The full path of `path`, `..` and links resolved, written as a person
/// would: without the `\\?\` that Windows puts before a resolved path.
pub(crate) fn full_path(path: &Path) -> std::io::Result<PathBuf> {
    path.canonicalize().map(without_verbatim)
}

/// `path` without a leading `\\?\` when an ordinary drive path follows it.
fn without_verbatim(path: PathBuf) -> PathBuf {
    let plain = path
        .to_string_lossy()
        .strip_prefix(r"\\?\")
        .filter(|rest| rest.as_bytes().get(1) == Some(&b':'))
        .map(PathBuf::from);
    plain.unwrap_or(path)
}

/// Who a review is from: who the flag or PINRAIL_REQUESTED_BY names, else
/// the coding agent the CLI runs under, else the CLI itself.
/// The agent's session, set on every submission without the agent asking.
fn with_session(body: &mut Value) {
    if let Some(session) = agent::session() {
        body["session"] = json!(session);
    }
}

/// The work items a review or a question is for: those named, none with
/// `--no-item`, or, left out, the one the session holds, which the app
/// finds; the app refuses it when the session holds several.
fn for_items(body: &mut Value, items: &[String], none: bool) {
    if none {
        body["items"] = json!([]);
    } else if !items.is_empty() {
        body["items"] = json!(items);
    }
}

/// " for PIN-35, PIN-36", or " for no work item", as the app answered the
/// review's items: what the stderr line adds after "submitted".
fn went_under(review: &Value) -> String {
    let Some(items) = review["items"].as_array() else {
        return String::new();
    };
    let keys: Vec<&str> = items.iter().filter_map(|i| i["key"].as_str()).collect();
    if keys.is_empty() {
        " for no work item".to_string()
    } else {
        format!(" for {}", keys.join(", "))
    }
}

fn requester(given: Option<&str>) -> String {
    if let Some(by) = given {
        return by.to_string();
    }
    match agent::detect() {
        Some(agent) => {
            out::note(format_args!(
                "requested by {agent}, the agent this runs under"
            ));
            agent
        }
        None => "pinrail-cli".to_string(),
    }
}

/// Asks the person the questions, waits for the answers and prints them.
#[derive(Args, Debug)]
struct StatusArgs {
    /// What the agent is doing, as one line of plain text of at most 200
    /// characters. With --note, the note's Markdown, or - to read it from
    /// stdin
    #[arg(value_name = "TEXT", required_unless_present_any = ["done", "file"])]
    text: Option<String>,
    /// The agent starts a new stage of work, which the text names, and which
    /// names the session in the app
    #[arg(long, conflicts_with = "done")]
    start: bool,
    /// The agent has finished its work in the session
    #[arg(long)]
    done: bool,
    /// The text is a note: Markdown of at most 10,000 characters, on as
    /// many lines as it needs
    #[arg(long, conflicts_with_all = ["start", "done"])]
    note: bool,
    /// With --note, read the note from this file
    #[arg(long, value_name = "PATH", requires = "note", conflicts_with = "text")]
    file: Option<PathBuf>,
    /// With --note, a file the note carries, under its own name or NAME;
    /// the note shows an image it refers to as ![…](attachment:NAME). Repeat
    /// for each file, ten at most
    #[arg(
        long = "attach",
        value_name = "PATH[=NAME]",
        value_parser = attachments::parse_flag,
        requires = "note"
    )]
    attachments: Vec<(String, PathBuf)>,
    /// Where the agent works, as for submit
    #[arg(long, value_parser = origin::parse)]
    origin: Option<BTreeMap<String, String>>,
    /// Who is working, as for submit
    #[arg(long, env = "PINRAIL_REQUESTED_BY")]
    requested_by: Option<String>,
    /// Do not start the server when it is not running
    #[arg(long)]
    no_start: bool,
}

fn status(client: &Client, args: StatusArgs, output: Output) -> Result<u8> {
    let Some(session) = agent::session() else {
        anyhow::bail!(
            "pinrail status needs an agent session, and none was found: run it from \
             an agent that sets its session id, such as CLAUDE_CODE_SESSION_ID"
        );
    };
    let agent = args
        .requested_by
        .or_else(agent::detect)
        .unwrap_or_else(|| "pinrail-cli".to_string());
    let kind = match (args.start, args.done, args.note) {
        (true, _, _) => "start",
        (_, true, _) => "done",
        (_, _, true) => "note",
        _ => "step",
    };
    // a note can come from a file or from stdin
    let text = match (&args.file, args.text) {
        (Some(file), _) => {
            std::fs::read_to_string(file).with_context(|| format!("reading {}", file.display()))?
        }
        (None, Some(text)) if args.note && text == "-" => {
            std::io::read_to_string(std::io::stdin()).context("reading stdin")?
        }
        (None, text) => text.unwrap_or_default(),
    };
    let mut body = json!({ "text": text, "kind": kind });
    if let Some(origin) = &args.origin {
        body["origin"] = json!(origin);
    }
    origin::drop_unknown(&mut body);
    origin::fill_quietly(&mut body);
    // a note's files go first, each only if the app lacks it
    let files = attachments::read(&attachments::collect(
        None,
        Path::new(""),
        &args.attachments,
    )?)?;
    if !files.is_empty() {
        body["attachments"] = attachments::declare(&files);
        attachments::upload(client, &files)?;
    }
    // the stage the app has, and the person's messages, which the agent
    // receives with its status
    let answer = client.status(&agent, &session, &body)?;
    output.data(&answer, |answer| {
        let stage = md::stage(answer);
        let notice = answer["browser_notice"]
            .as_str()
            .filter(|s| !s.is_empty())
            .map(|s| format!("{s}\n"))
            .unwrap_or_default();
        let messages = md::messages(&answer["messages"]);
        let children = md::child_messages(&answer["child_messages"]);
        [stage, notice, messages, children]
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    });
    // printed, so delivered; unacknowledged, they come again with the next
    // status a minute later
    let ids = |of: &str| -> Vec<i64> {
        answer[of]
            .as_array()
            .map(|m| m.iter().filter_map(|m| m["id"].as_i64()).collect())
            .unwrap_or_default()
    };
    let (ids, children) = (ids("messages"), ids("child_messages"));
    if !(ids.is_empty() && children.is_empty())
        && let Err(error) = client.acknowledge_messages(&agent, &session, &ids, &children)
    {
        eprintln!(
            "pinrail: the messages above were not marked as received ({error:#}); \
             they may be printed again"
        );
    }
    Ok(0)
}

fn ask(client: &Client, args: ask::AskArgs, output: Output) -> Result<u8> {
    wait_limit(args.timeout)?;
    let questions = args.questions()?;
    let mut body = json!({
        "kind": "question",
        "title": args.title.clone().unwrap_or_else(|| ask::title(&questions)),
        "payload": { "questions": questions },
        "requested_by": requester(args.requested_by.as_deref()),
    });
    if let Some(reply) = &args.suggest_reply {
        body["payload"]["suggested_reply"] = json!(reply);
    }
    with_session(&mut body);
    for_items(&mut body, &args.item, args.no_item);
    if let Some(origin) = &args.origin {
        body["origin"] = json!(origin);
    }
    // the questions' files go first, each only if the app lacks it
    let files = attachments::read(&attachments::collect(None, Path::new(""), args.files())?)?;
    if !files.is_empty() {
        body["attachments"] = attachments::declare(&files);
        attachments::upload(client, &files)?;
    }
    origin::drop_unknown(&mut body);
    origin::fill_from_git(&mut body);
    let review = client.submit(&body).map_err(context_hint)?;
    let id = review["id"]
        .as_str()
        .context("server returned a review without an id")?
        .to_string();
    let under = went_under(&review);
    eprintln!("pinrail: review {id} submitted{under}; waiting for the answers");
    let opts = WaitOpts {
        timeout: args.timeout,
        decision_out: None,
    };
    wait(client, &id, &opts, true, output)
}

/// Says where the new review is, then waits on it or prints it.
fn submitted(client: &Client, review: Value, args: &SubmitArgs, output: Output) -> Result<u8> {
    let id = review["id"]
        .as_str()
        .context("server returned a review without an id")?
        .to_string();
    // said at once, so whoever runs it has the id even while --wait blocks
    let under = went_under(&review);
    if args.wait {
        eprintln!("pinrail: review {id} submitted{under}; waiting for a decision");
    } else {
        eprintln!("pinrail: review {id} submitted{under}");
    }

    if args.wait {
        let opts = WaitOpts {
            timeout: args.timeout,
            decision_out: args.decision_out.clone(),
        };
        // the server just took the review: keep waiting through a restart
        wait(client, &id, &opts, true, output)
    } else {
        output.review(client, &review)?;
        Ok(0)
    }
}

/// Blocks until the review ends, by long polls of at most
/// `Client::POLL_SECS` each. A 204 or a dropped connection, such as the
/// server restarting, just loops, so a wait survives the app coming and
/// going. A server that goes away is waited for once it has answered
/// (`answered`); one that never did is not running.
fn wait(
    client: &Client,
    id: &str,
    opts: &WaitOpts,
    mut answered: bool,
    output: Output,
) -> Result<u8> {
    let timeout = wait_limit(opts.timeout)?;
    let deadline = (timeout > 0).then(|| Instant::now() + Duration::from_secs(timeout));
    let mut last_error = String::new();

    loop {
        let remaining = match deadline {
            Some(d) => {
                let left = d.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    eprintln!(
                        "pinrail: timed out after {timeout}s, review {id} is still pending. \
                         To keep waiting, run: pinrail wait {id} --timeout {timeout}"
                    );
                    return Ok(EXIT_TIMEOUT);
                }
                left.as_secs().clamp(1, Client::POLL_SECS)
            }
            None => Client::POLL_SECS,
        };

        let polled = client.wait(id, remaining);
        // a server that answers with an error is running, and may recover
        let server_error = polled
            .as_ref()
            .err()
            .and_then(|e| e.downcast_ref::<ApiError>())
            .map(|e| e.status >= 500);
        answered |= polled.is_ok() || server_error.is_some();
        match polled {
            Ok(Some(review)) => {
                let status = review["status"].as_str().unwrap_or("");
                if status == "pending" {
                    continue;
                }
                if status == "decided"
                    && let Some(path) = &opts.decision_out
                {
                    out::write_decision(path, &review["decision"]["data"])?;
                    out::note(format_args!("decision written to {}", path.display()));
                }
                output.review(client, &review)?;
                return Ok(match status {
                    "decided" => 0,
                    "discarded" if review["kind"] == "question" => {
                        let by = out::terminal_safe(
                            review["discarded_by"].as_str().unwrap_or("the person"),
                        );
                        match review["discarded_reason"].as_str().map(out::terminal_safe) {
                            Some(reason) => eprintln!(
                                "pinrail: {by} declined to answer: {reason}. Stop the work the questions were about."
                            ),
                            None => eprintln!(
                                "pinrail: {by} declined to answer. Stop the work the questions were about."
                            ),
                        }
                        EXIT_DISCARDED
                    }
                    "discarded" => {
                        // the person's "no, and stop": say so, with their reason
                        let by = out::terminal_safe(
                            review["discarded_by"].as_str().unwrap_or("the reviewer"),
                        );
                        match review["discarded_reason"].as_str().map(out::terminal_safe) {
                            Some(reason) => eprintln!(
                                "pinrail: review {id} was discarded by {by}: {reason}. Stop the work it was gating."
                            ),
                            None => eprintln!(
                                "pinrail: review {id} was discarded by {by}. Stop the work it was gating."
                            ),
                        }
                        EXIT_DISCARDED
                    }
                    "withdrawn" | "expired" => {
                        eprintln!("pinrail: review {id} was {status}, not decided");
                        EXIT_CLOSED
                    }
                    // a status a newer app knows and this CLI does not: an
                    // exit code for it would be a guess
                    other => anyhow::bail!(
                        "review {id} ended as {other:?}, which this pinrail does not know; update the pinrail command"
                    ),
                });
            }
            Ok(None) => continue,
            Err(err) if server_error == Some(false) => return Err(err),
            Err(err) if !answered => return Err(err.context(client.unreachable())),
            Err(err) => {
                let message = format!("{err:#}");
                if message != last_error {
                    eprintln!(
                        "pinrail: {}; retrying until the server is back",
                        out::terminal_safe(&message)
                    );
                    last_error = message;
                }
                std::thread::sleep(Duration::from_secs(2));
            }
        }
    }
}

/// JSON given on the command line itself: what starts as an object or an
/// array and names no file that exists.
fn is_inline_json(spec: &str) -> bool {
    let start = spec.trim_start();
    (start.starts_with('{') || start.starts_with('[')) && !std::path::Path::new(spec).exists()
}

/// Where a refusal about a plugin points: the list of those installed.
/// Whether `text` names an official plugin rather than a path: a plugin's
/// name, such as `list`, or `forgeplane/<name>`.
fn is_official_id(text: &str) -> bool {
    let name = text.strip_prefix("forgeplane/").unwrap_or(text);
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase())
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
}

const INSTALLED_HINT: &str = "Installed plugins: pinrail plugins";

/// The JSON a flag gives: inline, from a file, or from stdin with `-`.
fn read_json_arg(spec: &str) -> Result<Value> {
    if is_inline_json(spec) {
        return serde_json::from_str(spec).context("the JSON given inline is not valid JSON");
    }
    let text = if spec == "-" {
        std::io::read_to_string(std::io::stdin()).context("reading stdin")?
    } else {
        std::fs::read_to_string(spec).with_context(|| format!("reading {spec}"))?
    };
    serde_json::from_str(&text).with_context(|| format!("{spec} is not valid JSON"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_resolved_drive_path_loses_its_verbatim_prefix() {
        assert_eq!(
            without_verbatim(PathBuf::from(r"\\?\C:\Users\u\review")),
            PathBuf::from(r"C:\Users\u\review")
        );
        // a share, and a path that has no prefix, stay as they are
        let share = PathBuf::from(r"\\?\UNC\server\share\review");
        assert_eq!(without_verbatim(share.clone()), share);
        assert_eq!(
            without_verbatim(PathBuf::from("/home/u/review")),
            PathBuf::from("/home/u/review")
        );
    }
}
