//! The agents Pinrail starts in a terminal of the host. A run is written as
//! `starting` before the host is asked to spawn it, with its id in the
//! terminal's `run` label, so a spawn whose reply was lost is found again
//! when the core reconnects and is never started twice. Each run carries a
//! token in its environment, of which the core keeps only the digest.

use std::collections::{BTreeMap, HashMap, HashSet};

use chrono::{DateTime, Utc};
use pinrail_host_client::link::{HostError, HostLink, HostState};
use serde_json::{Value, json};

use crate::db::HostKind;
use crate::db::{NewRun, RunFilters, RunRow};
use crate::error::Error;
use crate::events::Notice;

/// The id of this computer's host.
pub const LOCAL: &str = "local";

/// How long a stopped agent has to exit before it is killed.
const STOP_GRACE_MS: u64 = 2_000;
/// How long everything on a server has to end before it is uninstalled.
const STOP_HOST_FOR: std::time::Duration = std::time::Duration::from_secs(20);

/// The environment variable that carries a run's token.
pub const TOKEN_VARIABLE: &str = "PINRAIL_RUN_TOKEN";

/// What to start.
#[derive(Debug, Clone)]
pub struct Start {
    /// The host to start on: [`LOCAL`], or the id of a server.
    pub host: String,
    pub agent: String,
    /// The folder to start in; empty for a chat.
    pub folder: String,
    /// Whether to start a chat, in a folder of its own that Pinrail makes.
    pub chat: bool,
    /// The first task, typed in as the agent's first prompt.
    pub task: Option<String>,
    /// The work item the session is started for, by its key: its note
    /// goes before the task in place of the session's.
    pub item: Option<String>,
    /// Extra arguments for this start, which may not turn the agent's
    /// permission checks off.
    pub args: Vec<String>,
    /// The arguments the person gave the agent in its settings, for every
    /// start: their own choice, permission checks included.
    pub agent_args: Vec<String>,
    pub cols: u16,
    pub rows: u16,
    /// `app` or `cli`.
    pub created_by: String,
    /// The session of the agent that started it, as `(agent, id)`, by
    /// Pinrail's id.
    pub parent: Option<(String, String)>,
    /// The files the person attached to the first task before the start,
    /// which the start moves into the session's folder.
    pub files: Option<StagedFiles>,
    /// The browser tab the person shares with the new session as it
    /// starts: the first task's note names it.
    pub browser_tab: Option<crate::browser_link::ToldTab>,
}

/// Files the person attached in the new session box: the names of the
/// files saved for the box's draft.
#[derive(Debug, Clone)]
pub struct StagedFiles {
    pub draft: String,
    pub names: Vec<String>,
}

/// What to resume: a stopped session, in a new terminal of the size
/// given.
#[derive(Debug, Clone)]
pub struct Resume {
    pub agent: String,
    pub session: String,
    pub cols: u16,
    pub rows: u16,
    /// `app` or `cli`.
    pub created_by: String,
    /// Resume a session still running in another terminal, for an agent
    /// that allows it: the person was warned.
    pub anyway: bool,
    /// The folder to resume in, chosen by the person when the session's
    /// own is gone; the session's folder from then on.
    pub folder: Option<String>,
    /// The arguments the person gave the agent in its settings.
    pub agent_args: Vec<String>,
}

/// How soon after it began a resumed agent that exits with an error is
/// taken to have failed to resume.
const RESUME_FAILS_WITHIN: chrono::Duration = chrono::Duration::seconds(3);

/// Why a run could not be started or stopped.
#[derive(Debug)]
pub enum RunError {
    /// A field of the request is wrong, as the message says.
    Invalid {
        field: String,
        message: String,
    },
    /// The agent is not installed on the host.
    AgentNotFound(String),
    /// The host runs as many terminals as it may.
    Limit(String),
    /// The folder does not exist.
    FolderMissing(String),
    /// The terminal host is not connected.
    HostOffline,
    /// No such run.
    NotFound(String),
    /// The host failed to start the agent, as the message says.
    StartFailed(String),
    /// The session already runs: in a run of Pinrail's, or in a terminal
    /// outside Pinrail, by the process that last reported, which can be
    /// resumed `anyway` when its agent allows two processes on a session.
    AlreadyRunning {
        run: Option<Box<RunRow>>,
        process: Option<i64>,
        anyway: bool,
    },
    /// Pinrail cannot resume the session, as the message says.
    NotResumable(String),
    /// The host did not type the message: `used_since_idle`,
    /// `not_foreground`, `needs_input`, `exited`, `busy`, or `not_typed` for an agent
    /// Pinrail does not type into.
    NotTyped(&'static str),
    Core(Error),
}

impl RunError {
    fn invalid(field: &str, message: impl Into<String>) -> Self {
        RunError::Invalid {
            field: field.to_string(),
            message: message.into(),
        }
    }

    /// The error's kind, as the API names it.
    pub fn code(&self) -> &'static str {
        match self {
            RunError::Invalid { .. } => "invalid",
            RunError::AgentNotFound(_) => "agent_not_found",
            RunError::Limit(_) => "limit",
            RunError::FolderMissing(_) => "folder_missing",
            RunError::HostOffline => "host_offline",
            RunError::NotFound(_) => "not_found",
            RunError::StartFailed(_) => "start_failed",
            RunError::AlreadyRunning { .. } => "already_running",
            RunError::NotResumable(_) => "not_resumable",
            RunError::NotTyped(code) => code,
            RunError::Core(_) => "internal",
        }
    }
}

impl std::fmt::Display for RunError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            RunError::Invalid { field, message } => write!(f, "{field}: {message}"),
            RunError::AgentNotFound(message)
            | RunError::Limit(message)
            | RunError::StartFailed(message)
            | RunError::NotResumable(message) => write!(f, "{message}"),
            RunError::NotTyped(code) => write!(
                f,
                "{}",
                match *code {
                    "used_since_idle" => "You used the terminal after the agent finished.",
                    "not_foreground" => "Another program holds the agent's terminal.",
                    "needs_input" => "The agent waits for your answer in its terminal.",
                    "exited" => "The agent has exited.",
                    "busy" => "Another message is being typed.",
                    _ => "Pinrail does not type messages into this agent.",
                }
            ),
            RunError::AlreadyRunning { run: Some(_), .. } => {
                write!(f, "This session is already running.")
            }
            RunError::AlreadyRunning { run: None, .. } => {
                write!(f, "This session is already running in another terminal.")
            }
            RunError::FolderMissing(folder) => write!(f, "{folder} does not exist"),
            RunError::HostOffline => write!(f, "the terminal host is not connected"),
            RunError::NotFound(run) => write!(f, "run {run} not found"),
            RunError::Core(error) => write!(f, "{}", error.message()),
        }
    }
}

impl std::error::Error for RunError {}

impl From<rusqlite::Error> for RunError {
    fn from(error: rusqlite::Error) -> Self {
        RunError::Core(error.into())
    }
}

/// The spawns the host has not answered yet. Held while a spawn's answer
/// is recorded and while an exit is matched to its run, so that an agent
/// that exits at once still ends its run.
#[derive(Debug, Default)]
pub(super) struct Spawns {
    /// The runs being spawned, which reconciling leaves alone.
    running: HashSet<String>,
    /// How many times the host's terminals were about to be listed for
    /// reconciling.
    listings: u64,
    /// The live runs whose spawn the host answered, each with the number
    /// of listings begun by then: a list taken before the answer may not
    /// have the run's terminal.
    answered: HashMap<String, u64>,
    /// The `exited` events of terminals no run had yet, by terminal.
    exits: HashMap<String, Value>,
    /// The runs started with a `local_id` in the last 10 minutes, by it:
    /// the run, and when it started.
    recent: HashMap<String, (String, std::time::Instant)>,
    /// The resumes being spawned, by session as `(agent, id)`: a second
    /// resume of the session meanwhile returns the same run.
    resuming: HashMap<(String, String), String>,
}

/// How long a start's `local_id` names its run.
const LOCAL_ID_FOR: std::time::Duration = std::time::Duration::from_secs(600);

/// What reconciling with the host's terminals changed.
#[derive(Debug, Default)]
pub struct Reconciled {
    /// The runs that ended, with why.
    pub ended: Vec<RunRow>,
    /// The terminals of this host's runs that are no longer live, to stop.
    pub orphans: Vec<String>,
}

impl super::Runtime {
    /// The first task as the agent gets it: after Pinrail's note, which
    /// names the session that gave it when the person did not. The run
    /// keeps the task as it was written.
    pub(crate) fn noted_task(&self, start: &Start) -> Result<Option<String>, RunError> {
        let Some(task) = start.task.as_deref().filter(|t| !t.trim().is_empty()) else {
            return Ok(None);
        };
        let note = match &start.item {
            Some(key) => crate::preamble::for_item(key),
            None => crate::preamble::for_session(),
        };
        let sender = match &start.parent {
            Some((agent, id)) => Some(crate::preamble::for_sender(&crate::db::Sender {
                agent: agent.clone(),
                id: id.clone(),
                name: self.db.session_label(agent, id)?,
                relation: crate::db::Relation::Parent,
            })),
            None => None,
        };
        let tab = start
            .browser_tab
            .as_ref()
            .map(|tab| crate::browser_link::introduce(tab).0);
        let parts: Vec<&str> = [Some(note.as_str()), sender.as_deref(), tab.as_deref()]
            .into_iter()
            .flatten()
            .collect();
        Ok(crate::preamble::combine(&parts).map(|note| crate::preamble::before(&note, task)))
    }

    /// Has the agent trust the folder of the chats, so that it does not ask
    /// the person about each one. When that fails, it asks.
    async fn trust_chats(&self, agent: &'static dyn pinrail_runtime::Agent) {
        let Some(home) = self.home.clone() else {
            return;
        };
        let chats = self.chats.clone();
        let trusted = tokio::task::spawn_blocking(move || {
            let env = |key: &str| std::env::var(key).ok();
            pinrail_runtime::trust_chats(agent, &home, &env, &chats)
        })
        .await;
        if let Ok(Err(error)) = trusted {
            tracing::info!("{} may ask about a chat's folder: {error}", agent.spec().id);
        }
    }

    /// Starts `start.agent` in a new terminal of the host, and returns its
    /// run: `running`, or still `starting` when the host's reply was lost,
    /// which the next reconnect settles.
    pub async fn start(&self, start: &Start) -> Result<RunRow, RunError> {
        let agent = pinrail_runtime::adapter(&start.agent).ok_or_else(|| {
            RunError::invalid("agent", format!("Pinrail cannot start {}", start.agent))
        })?;
        if let Some(arg) = pinrail_runtime::skips_checks(agent, &start.args) {
            return Err(RunError::invalid(
                "args",
                format!("Pinrail does not start agents with permission checks turned off ({arg})."),
            ));
        }
        if let Some(arg) = pinrail_runtime::reserved_arg(agent, &start.args)
            .or_else(|| pinrail_runtime::reserved_arg(agent, &start.agent_args))
        {
            return Err(RunError::invalid(
                "args",
                format!("Pinrail sets {arg} itself to name or resume the session."),
            ));
        }
        // the agent's own arguments first, then this start's
        let args: Vec<String> = start
            .agent_args
            .iter()
            .chain(&start.args)
            .cloned()
            .collect();
        let remote = start.host != LOCAL;
        match (start.chat, start.folder.trim().is_empty()) {
            (false, true) => {
                return Err(RunError::invalid("folder", "name the folder to start in"));
            }
            (true, false) => {
                return Err(RunError::invalid(
                    "folder",
                    "a chat has a folder of its own",
                ));
            }
            _ => {}
        }
        if remote
            && self
                .db
                .host(&start.host)?
                .is_none_or(|h| h.kind != HostKind::Ssh && h.kind != HostKind::Direct)
        {
            return Err(RunError::invalid("host", format!("no host {}", start.host)));
        }
        let link = self.ready_link(&start.host).ok_or(RunError::HostOffline)?;
        // the session has Pinrail's id from the start; the agent's own id
        // is the one Pinrail chose, or comes with the agent's first report
        let session = crate::id::next_session();
        let with_files;
        let start = match &start.files {
            Some(files) if !files.names.is_empty() => {
                with_files = Start {
                    task: Some(
                        self.take_files(
                            remote.then_some(&link),
                            &start.agent,
                            &session,
                            start.task.as_deref(),
                            files,
                        )
                        .await?,
                    ),
                    ..start.clone()
                };
                &with_files
            }
            _ => start,
        };
        let folder = if start.chat && remote {
            let folder = server_chat_folder(&link, &start.agent, &session).await?;
            self.db
                .create_chat(&start.agent, &session, &folder, Utc::now())?;
            folder
        } else if start.chat {
            // known first, or the sweep would remove its new, empty folder
            let folder = self.chats.join(&session).to_string_lossy().into_owned();
            self.db
                .create_chat(&start.agent, &session, &folder, Utc::now())?;
            make_chat_folder(&folder)?;
            self.trust_chats(agent).await;
            folder
        } else {
            start.folder.clone()
        };
        let args = [args, trust_args(agent, start.chat, &folder)].concat();
        let session_id = new_uuid();
        let task = self.noted_task(start)?;
        let plan = pinrail_runtime::start_plan(
            agent,
            &pinrail_runtime::StartRequest {
                task: task.as_deref(),
                extra_args: &args,
                session_id: &session_id,
            },
        )
        .ok_or_else(|| {
            RunError::invalid("agent", format!("Pinrail cannot start {}", start.agent))
        })?;

        // the session's files and the checkout are on the host's machine
        let (argv, checkout) = if remote {
            (self.with_server_files(&link, agent, plan.argv).await, None)
        } else {
            (
                self.with_session_files(agent, plan.argv),
                checkout_of(&folder).await,
            )
        };
        let id = crate::id::next_run();
        let token = new_token();
        let run = {
            // recorded and marked as being spawned under one lock, so that
            // reconciling never sees the run without its spawn
            let mut spawns = self.spawns();
            let run = self.db.insert_run(
                &NewRun {
                    id: &id,
                    host: &start.host,
                    agent: &start.agent,
                    kind: "start",
                    folder: &folder,
                    argv: &argv,
                    task: start.task.as_deref(),
                    // what starting it again needs: the rest is added then
                    args: &start.args,
                    created_by: &start.created_by,
                    token_digest: &super::digest(&token),
                    session: Some(&session),
                    agent_session: plan.session.as_deref(),
                    checkout: checkout.as_ref(),
                    parent: start.parent.as_ref().map(|(a, s)| (a.as_str(), s.as_str())),
                },
                Utc::now(),
            )?;
            spawns.running.insert(id);
            run
        };
        self.spawn(&link, run, &argv, start.cols, start.rows, token)
            .await
    }

    /// Stops the agents of the session's runs whose host Pinrail lost that
    /// still run, and returns their processes: asked to end first, then
    /// killed if they have not after a few seconds.
    async fn stop_lost(&self, key: &(String, String)) -> Result<Vec<(i64, String)>, RunError> {
        let lost: Vec<(i64, String)> = self
            .db
            .runs(&RunFilters {
                live: Some(false),
                session: Some(key.clone()),
                ..RunFilters::default()
            })?
            .into_iter()
            .filter(|r| r.end_reason.as_deref() == Some("host_lost"))
            .filter_map(|r| r.process)
            .filter(|(pid, started)| crate::presence::alive(*pid, started))
            .collect();
        // the agent a lost run's launcher started, as cmd starts one on
        // Windows: the session's own process, below one of them
        let mut lost = lost;
        if let Some((pid, started)) = self.db.session_process(&key.0, &key.1)?
            && !lost.contains(&(pid, started.clone()))
            && crate::presence::alive(pid, &started)
            && let Ok(agent) = u32::try_from(pid)
            && let Some(parent) = pinrail_runtime::process::process(agent).map(|p| p.parent)
            && pinrail_runtime::process::ancestor(parent, &|p| {
                lost.iter()
                    .any(|(l, s)| *l == i64::from(p.pid) && *s == p.started)
            })
            .is_some()
        {
            lost.push((pid, started));
        }
        let lost = lost;
        let send = |force| {
            for (pid, started) in &lost {
                if let Ok(pid) = u32::try_from(*pid) {
                    pinrail_runtime::process::stop(pid, started, force);
                }
            }
        };
        let running = || {
            lost.iter()
                .any(|(pid, started)| crate::presence::alive(*pid, started))
        };
        send(false);
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3);
        while running() && tokio::time::Instant::now() < deadline {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
        if running() {
            send(true);
        }
        Ok(lost)
    }

    /// Moves the files attached before the start into the folder of
    /// `session`, and returns the first task with their paths after it,
    /// each on a line of its own, as a message carries them. For a session
    /// on the server `link` reaches, the files are uploaded to the session's
    /// folder there, and the task names their paths on the server.
    async fn take_files(
        &self,
        link: Option<&pinrail_host_client::link::HostLink>,
        agent: &str,
        session: &str,
        task: Option<&str>,
        files: &StagedFiles,
    ) -> Result<String, RunError> {
        let folder = self.session_files.join(agent).join(session).join("files");
        let paths = crate::session_files::take_staged(
            &self.session_files,
            &files.draft,
            &files.names,
            &folder,
        )
        .map_err(|error| match error {
            Error::Invalid(_) => RunError::invalid("files", error.message()),
            error => RunError::Core(error),
        })?;
        let mut named = Vec::new();
        for path in &paths {
            let path = match link {
                Some(link) => {
                    let name = path
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    crate::uploads::upload(link, agent, session, &name, path)
                        .await
                        .map_err(|e| RunError::Core(Error::Unavailable(e)))?
                }
                None => path.to_string_lossy().into_owned(),
            };
            named.push(quote_path(&path));
        }
        let paths = named;
        let task = task.unwrap_or("").trim();
        Ok(if task.is_empty() {
            paths.join("\n")
        } else {
            format!("{task}\n\n{}", paths.join("\n"))
        })
    }

    /// A command with the arguments that let the agent on the server `link`
    /// reaches read the files attached to sessions there, for an agent that
    /// needs them.
    async fn with_server_files(
        &self,
        link: &pinrail_host_client::link::HostLink,
        agent: &dyn pinrail_runtime::Agent,
        argv: Vec<String>,
    ) -> Vec<String> {
        match link.call("machine.files_root", serde_json::json!({})).await {
            Ok(root) => match root["path"].as_str() {
                Some(root) => pinrail_runtime::with_read_folder(agent, argv, root),
                None => argv,
            },
            Err(_) => argv,
        }
    }

    /// A command with the arguments that let the agent read the files
    /// attached to sessions, for an agent that needs them.
    fn with_session_files(
        &self,
        agent: &dyn pinrail_runtime::Agent,
        argv: Vec<String>,
    ) -> Vec<String> {
        pinrail_runtime::with_read_folder(agent, argv, &self.session_files.to_string_lossy())
    }

    /// The host of the session's latest run, by Pinrail's id: this
    /// computer for a session Pinrail started no run of.
    pub fn session_host(&self, agent: &str, session: &str) -> Result<String, RunError> {
        Ok(self
            .db
            .runs(&RunFilters {
                session: Some((agent.to_string(), session.to_string())),
                ..RunFilters::default()
            })?
            .into_iter()
            .next()
            .map_or_else(|| LOCAL.to_string(), |run| run.host))
    }

    /// Resumes a stopped session in a new terminal, in the folder it
    /// worked in, and returns its run. Refuses a session that already
    /// runs, in Pinrail or in another terminal, and one whose folder is
    /// gone. A second resume while the first is starting returns the
    /// first's run.
    pub async fn resume(&self, resume: &Resume) -> Result<RunRow, RunError> {
        let key = (resume.agent.clone(), resume.session.clone());
        let now = Utc::now();
        let session = self
            .db
            .session(&resume.agent, &resume.session, now)?
            .ok_or_else(|| {
                RunError::NotFound(format!("session {}/{}", resume.agent, resume.session))
            })?;
        let agent = pinrail_runtime::adapter(&resume.agent).ok_or_else(|| {
            RunError::NotResumable(format!("Pinrail cannot resume {} sessions.", resume.agent))
        })?;
        let cannot =
            || RunError::NotResumable(format!("Pinrail cannot resume {} sessions.", resume.agent));
        if agent.resume("session").is_none() {
            return Err(cannot());
        }
        // the agent resumes the session by its own id
        let agent_session = session.agent_session.clone().ok_or_else(|| {
            RunError::NotResumable(
                "Pinrail does not know the agent's own id for this session.".into(),
            )
        })?;
        let before = session.clone();
        let own = session.folder.clone().unwrap_or_default();
        let is_chat = session.kind == crate::db::SessionKind::Chat;
        if let Some(folder) = &resume.folder
            && is_chat
            && crate::db::in_chat_folder(&own, folder)
        {
            return Err(RunError::invalid("folder", crate::db::IN_CHAT_FOLDER));
        }
        // a chat resumed in a folder the person chose is one no longer
        let chat = is_chat && resume.folder.as_ref().is_none_or(|f| f.is_empty());
        let trust = trust_args(agent, chat, &own);
        let args = [resume.agent_args.clone(), trust].concat();
        let argv = agent
            .resume_with(&agent_session, &args)
            .ok_or_else(cannot)?;
        // the host of the session's latest run, which has its folder
        let host = self.session_host(&key.0, &key.1)?;
        let remote = host != LOCAL;
        let link = self.ready_link(&host).ok_or(RunError::HostOffline)?;
        if chat && remote {
            // the one a chat continued after /clear works in has the name of
            // the session before it
            let made_for = own.rsplit(['/', '\\']).next().unwrap_or(&resume.session);
            server_chat_folder(&link, &resume.agent, made_for).await?;
        }
        let argv = if remote {
            self.with_server_files(&link, agent, argv).await
        } else {
            self.with_session_files(agent, argv)
        };
        // an agent of this session that a lost host left running answers it
        // beside the one resumed, and no viewer can reach it: it is stopped.
        // The processes of a server are not this computer's to look at.
        let lost = if remote {
            Vec::new()
        } else {
            self.stop_lost(&key).await?
        };
        let token = new_token();
        let run = {
            // checked and recorded under one lock, so that two resumes of
            // the session never both start
            let mut spawns = self.spawns();
            if let Some(run) = spawns
                .resuming
                .get(&key)
                .and_then(|id| self.db.run(id).ok().flatten())
            {
                return Ok(run);
            }
            if let Some(run) = self
                .live_runs()?
                .into_iter()
                .find(|r| r.session.as_ref() == Some(&key))
            {
                return Err(RunError::AlreadyRunning {
                    run: Some(Box::new(run)),
                    process: None,
                    anyway: false,
                });
            }
            let outside = self
                .db
                .session_process(&resume.agent, &resume.session)?
                .filter(|_| !remote)
                .filter(|process| !lost.contains(process))
                .filter(|(pid, started)| crate::presence::alive(*pid, started));
            if let Some((pid, _)) = outside
                && !(resume.anyway && agent.resumes_while_running())
            {
                return Err(RunError::AlreadyRunning {
                    run: None,
                    process: Some(pid),
                    anyway: agent.resumes_while_running(),
                });
            }
            let chosen = resume.folder.clone().filter(|f| !f.is_empty());
            let folder = match chosen.clone().or(session.folder.filter(|f| !f.is_empty())) {
                Some(folder) => folder,
                None => self
                    .db
                    .runs(&RunFilters {
                        session: Some(key.clone()),
                        ..RunFilters::default()
                    })?
                    .into_iter()
                    .next()
                    .map(|r| r.folder)
                    .ok_or_else(|| {
                        RunError::NotResumable("Pinrail does not know the session's folder.".into())
                    })?,
            };
            if chat && !remote {
                make_chat_folder(&folder)?;
            }
            // a server's host says when the folder is gone
            if !remote && !std::path::Path::new(&folder).is_dir() {
                return Err(RunError::FolderMissing(folder));
            }
            if let Some(chosen) = &chosen {
                self.db
                    .set_session_folder(&resume.agent, &resume.session, chosen)?;
            }
            let id = crate::id::next_run();
            // a session started before its folder was read, or outside
            // Pinrail with no hooks, learns its repository now; git answers
            // in milliseconds, and the start waits for the lock anyway
            let checkout = (session.repo.is_none() && !remote)
                .then(|| pinrail_runtime::checkout::of(std::path::Path::new(&folder)))
                .flatten();
            let run = self.db.insert_run(
                &NewRun {
                    id: &id,
                    host: &host,
                    agent: &resume.agent,
                    kind: "resume",
                    folder: &folder,
                    argv: &argv,
                    task: None,
                    args: &[],
                    created_by: &resume.created_by,
                    token_digest: &super::digest(&token),
                    session: Some(&resume.session),
                    agent_session: Some(&agent_session),
                    checkout: checkout.as_ref(),
                    parent: None,
                },
                now,
            )?;
            spawns.running.insert(id.clone());
            spawns.resuming.insert(key.clone(), id);
            run
        };
        let result = self
            .spawn(&link, run, &argv, resume.cols, resume.rows, token)
            .await;
        self.spawns().resuming.remove(&key);
        if result.is_err() && resume.folder.as_ref().is_some_and(|f| !f.is_empty()) {
            // it did not start in the chosen folder: the next resume is in
            // the session's own again
            self.db.restore_session_folder(&before)?;
        }
        result
    }

    /// Types `text` into a live run's terminal as a prompt, with its
    /// agent's plan, and submits it. The host types only while the run's
    /// own agent process holds the terminal, and, unless `anyway`, only if
    /// the person has not used the terminal since `idle_since`, when the
    /// agent last became idle. Answers once the text has been submitted.
    pub async fn type_message(
        &self,
        run: &str,
        text: &str,
        idle_since: Option<DateTime<Utc>>,
        anyway: bool,
    ) -> Result<(), RunError> {
        let row = self
            .db
            .run(run)?
            .ok_or_else(|| RunError::NotFound(run.to_string()))?;
        let (Some(terminal), true) = (row.terminal.as_deref(), row.is_live()) else {
            return Err(RunError::NotTyped("exited"));
        };
        let plan = pinrail_runtime::adapter(&row.agent)
            .and_then(|a| a.submit())
            .ok_or(RunError::NotTyped("not_typed"))?;
        let link = self.ready_link(&row.host).ok_or(RunError::HostOffline)?;
        let reply = link
            .call(
                "terminal.submit",
                json!({
                    "terminal": terminal,
                    "text": text,
                    "bracketed": plan.bracketed,
                    "settle_ms": plan.settle_ms,
                    "max_ms": plan.max_ms,
                    "submit": plan.submit,
                    "clear": plan.clear,
                    "expect_pid": row.process.as_ref().map(|(pid, _)| pid),
                    "idle_since": idle_since.map(crate::reviews::iso),
                    "anyway": anyway,
                    "unless_blocked": plan.trusts_blocked,
                }),
            )
            .await;
        match reply {
            Ok(_) => Ok(()),
            Err(HostError::Refused { code, message }) => Err(match code.as_str() {
                "used_since_idle" => RunError::NotTyped("used_since_idle"),
                "not_foreground" => RunError::NotTyped("not_foreground"),
                "needs_input" => RunError::NotTyped("needs_input"),
                "busy" => RunError::NotTyped("busy"),
                "exited" | "not_found" => RunError::NotTyped("exited"),
                _ => RunError::StartFailed(message),
            }),
            Err(_) => Err(RunError::HostOffline),
        }
    }

    /// Types the submit keys of a live run's agent again, alone, for a
    /// message it did not take. The host types only while the run's own
    /// agent process holds the terminal, and only if the person has not
    /// used the terminal since `typed_at`, when the message was typed.
    pub async fn submit_again(&self, run: &str, typed_at: DateTime<Utc>) -> Result<(), RunError> {
        let row = self
            .db
            .run(run)?
            .ok_or_else(|| RunError::NotFound(run.to_string()))?;
        let (Some(terminal), true) = (row.terminal.as_deref(), row.is_live()) else {
            return Err(RunError::NotTyped("exited"));
        };
        let plan = pinrail_runtime::adapter(&row.agent)
            .and_then(|a| a.submit())
            .ok_or(RunError::NotTyped("not_typed"))?;
        let link = self.ready_link(&row.host).ok_or(RunError::HostOffline)?;
        link.call(
            "terminal.submit",
            json!({
                "terminal": terminal,
                "text": "",
                "submit": plan.submit,
                "startup_quiet_ms": 0,
                "expect_pid": row.process.as_ref().map(|(pid, _)| pid),
                "idle_since": crate::reviews::iso(typed_at),
                "anyway": false,
                "unless_blocked": plan.trusts_blocked,
            }),
        )
        .await
        .map(|_| ())
        .map_err(|error| match error {
            HostError::Refused { code, message } => match code.as_str() {
                "used_since_idle" => RunError::NotTyped("used_since_idle"),
                "not_foreground" => RunError::NotTyped("not_foreground"),
                "needs_input" => RunError::NotTyped("needs_input"),
                "busy" => RunError::NotTyped("busy"),
                "exited" | "not_found" => RunError::NotTyped("exited"),
                _ => RunError::StartFailed(message),
            },
            _ => RunError::HostOffline,
        })
    }

    /// Asks the host to spawn a run just recorded as `starting` and marked
    /// as being spawned, with the token in its environment, and returns
    /// the run as the reply leaves it.
    async fn spawn(
        &self,
        link: &HostLink,
        run: RunRow,
        argv: &[String],
        cols: u16,
        rows: u16,
        token: String,
    ) -> Result<RunRow, RunError> {
        let id = run.id.clone();
        let folder = run.folder.clone();
        // what the app's own environment says is of this computer
        let mut env: BTreeMap<String, String> = if run.host == LOCAL {
            self.run_env.clone()
        } else {
            BTreeMap::new()
        };
        // what the agent needs of its terminal, as Cursor its TERM_PROGRAM
        if let Some(agent) = pinrail_runtime::adapter(&run.agent) {
            for (name, value) in agent.run_env() {
                env.insert((*name).to_string(), (*value).to_string());
            }
        }
        env.insert(TOKEN_VARIABLE.to_string(), token);
        // the pinrail command of a run on a server reaches this core
        // through its host's forwarder
        if run.host != LOCAL
            && let Some(url) = self.forwarder_of(&run.host, link).await
        {
            env.insert("PINRAIL_URL".to_string(), url);
        }
        let reply = link
            .call(
                "terminal.spawn",
                json!({
                    "argv": argv,
                    "cwd": folder,
                    "cols": cols,
                    "rows": rows,
                    "env": env,
                    "session_env": self.session_env(&run.host),
                    "labels": {"run": id, "core": self.owner()},
                }),
            )
            .await;
        let mut spawns = self.spawns();
        spawns.running.remove(&id);
        let listings = spawns.listings;
        spawns.answered.insert(id.clone(), listings);
        match reply {
            Ok(reply) => {
                // the start adds a session, which can change the preferred agent
                self.lock_startable().by_use = None;
                let terminal = reply["terminal"].as_str().unwrap_or_default();
                let run = self
                    .spawned(&id, terminal, process_of(&reply))?
                    .unwrap_or(run);
                // an agent that exited before its spawn was recorded
                match spawns.exits.remove(terminal) {
                    Some(exit) => {
                        drop(spawns);
                        Ok(self.exited(&exit)?.unwrap_or(run))
                    }
                    None => Ok(run),
                }
            }
            // whether the host spawned it is known on the next connect
            Err(HostError::Unknown) => Ok(run),
            Err(error) => {
                drop(spawns);
                self.end(&id, "start_failed", None, None)?;
                Err(match error {
                    HostError::Refused { code, message } => match code.as_str() {
                        "not_found" => {
                            // what the host found of the agents is out of date
                            self.lock_startable().stale = true;
                            RunError::AgentNotFound(message)
                        }
                        "folder_missing" => RunError::FolderMissing(folder.clone()),
                        "limit" => RunError::Limit(message),
                        _ => RunError::StartFailed(message),
                    },
                    _ => RunError::HostOffline,
                })
            }
        }
    }

    /// [`Self::start`], once for each `local_id` in 10 minutes: a start
    /// with the `local_id` of an earlier one returns that run.
    pub async fn start_once(
        &self,
        local_id: Option<&str>,
        start: &Start,
    ) -> Result<RunRow, RunError> {
        let Some(local_id) = local_id else {
            return self.start(start).await;
        };
        let earlier = {
            let mut spawns = self.spawns();
            spawns
                .recent
                .retain(|_, (_, at)| at.elapsed() < LOCAL_ID_FOR);
            spawns.recent.get(local_id).map(|(run, _)| run.clone())
        };
        if let Some(run) = earlier.and_then(|id| self.db.run(&id).ok().flatten()) {
            return Ok(run);
        }
        let run = self.start(start).await?;
        self.spawns().recent.insert(
            local_id.to_string(),
            (run.id.clone(), std::time::Instant::now()),
        );
        Ok(run)
    }

    /// Stops a run's agent: it has 2 seconds to exit, or none with
    /// `force`. The run ends when the host reports that the agent exited.
    /// Stops the run as [`Self::stop`] does, recording that the agent of
    /// `by` stopped it.
    pub async fn stop_by(
        &self,
        run: &str,
        force: bool,
        by: Option<&(String, String)>,
    ) -> Result<(), RunError> {
        if let Some((agent, session)) = by
            && self.db.run(run)?.is_some_and(|row| row.is_live())
        {
            self.db.record_stop(run, agent, session)?;
        }
        self.stop(run, force).await
    }

    pub async fn stop(&self, run: &str, force: bool) -> Result<(), RunError> {
        let row = self
            .db
            .run(run)?
            .ok_or_else(|| RunError::NotFound(run.to_string()))?;
        if !row.is_live() {
            return Ok(());
        }
        let Some(terminal) = row.terminal else {
            // not spawned yet: a terminal that turns up for it later names
            // no live run, and is stopped when the core reconciles
            self.end(run, "stopped", None, None)?;
            return Ok(());
        };
        let link = self.ready_link(&row.host).ok_or(RunError::HostOffline)?;
        let grace = if force { 0 } else { STOP_GRACE_MS };
        match link
            .call(
                "terminal.stop",
                json!({"terminal": terminal, "grace_ms": grace}),
            )
            .await
        {
            Ok(_) => Ok(()),
            // the terminal is gone: the next reconcile ends the run
            Err(HostError::Refused { code, .. }) if code == "not_found" => Ok(()),
            Err(HostError::Refused { message, .. }) => Err(RunError::StartFailed(message)),
            Err(_) => Err(RunError::HostOffline),
        }
    }

    /// Ends the run of a terminal that exited, for the host's `exited`
    /// event. Returns the run when it ended now.
    /// The report an OSC 7501 record of a run's terminal makes for the
    /// session the run is bound to, as §6.2 of the runtime spec maps it,
    /// with that session's agent and id. `None` for a record about a child,
    /// such as a subagent, for `clear`, and for a terminal with no live run
    /// bound to a session.
    pub fn program_status(
        &self,
        params: &Value,
        now: chrono::DateTime<chrono::Utc>,
    ) -> Result<Option<(String, String, crate::db::Report)>, RunError> {
        use crate::db::ReportEvent;
        let Some(terminal) = params["terminal"].as_str() else {
            return Ok(None);
        };
        // a child's record leaves the session's state as it is
        if params["id"].as_str().is_some_and(|id| !id.is_empty()) {
            return Ok(None);
        }
        let message = params["msg"]
            .as_str()
            .filter(|m| !m.is_empty())
            .map(|m| m.chars().take(200).collect::<String>());
        let mut event = match params["state"].as_str() {
            Some("working") => ReportEvent::Working,
            Some("blocked") => ReportEvent::NeedsInput {
                kind: match params["kind"].as_str() {
                    Some(kind @ ("question" | "auth")) => kind.to_string(),
                    _ => "permission".to_string(),
                },
                tool: None,
                summary: message,
            },
            Some("done") => ReportEvent::TurnEnded {
                end: "done".to_string(),
                reply: None,
            },
            // the agent waits for a prompt: at its start, or after the
            // person interrupted a turn
            Some("idle") => ReportEvent::TurnEnded {
                end: "interrupted".to_string(),
                reply: None,
            },
            Some("error") => ReportEvent::TurnEnded {
                end: "failed".to_string(),
                reply: message,
            },
            _ => return Ok(None),
        };
        let Some(run) = self
            .live_runs()?
            .into_iter()
            .find(|r| r.terminal.as_deref() == Some(terminal))
        else {
            return Ok(None);
        };
        let Some((agent, session)) = run.session else {
            return Ok(None);
        };
        if let ReportEvent::NeedsInput {
            ref kind,
            ref summary,
            ..
        } = event
            && let Some(adapter) = pinrail_runtime::adapter(&agent)
        {
            let latest = self.db.latest_turn(&agent, &session)?;
            let fallback_transcript = match latest.as_ref().and_then(|t| t.transcript.as_deref()) {
                Some(_) => None,
                None => self.db.transcript_path(&agent, &session)?,
            };
            let transcript = latest
                .as_ref()
                .and_then(|t| t.transcript.as_deref())
                .or(fallback_transcript.as_deref())
                .map(std::path::Path::new);
            match adapter.check_blocked(kind, summary.as_deref(), transcript) {
                pinrail_runtime::BlockedCheck::Waiting => {}
                pinrail_runtime::BlockedCheck::Ignore => return Ok(None),
                pinrail_runtime::BlockedCheck::TurnDone => {
                    if latest.as_ref().is_some_and(|t| !t.ended) {
                        event = ReportEvent::TurnEnded {
                            end: "done".to_string(),
                            reply: None,
                        };
                    } else if self
                        .db
                        .presence(&agent, &session)?
                        .is_some_and(|p| p.state == "idle")
                    {
                        return Ok(None);
                    } else {
                        event = ReportEvent::TurnEnded {
                            end: "interrupted".to_string(),
                            reply: None,
                        };
                    }
                }
            }
        }
        let report = crate::db::Report {
            event,
            at: now,
            process: run.process,
            origin: Default::default(),
            transcript_path: None,
            agent_turn: None,
            cut: false,
            source: crate::db::Source::Terminal,
        };
        Ok(Some((agent, session, report)))
    }

    /// The report a desktop notification of a run's terminal makes for the
    /// session the run is bound to, when the run's agent says what it waits
    /// for in it, as Cursor asks a permission. It is the host's observation,
    /// not the terminal's state: the agent's hooks set the state after it.
    pub fn notification(
        &self,
        params: &Value,
        now: chrono::DateTime<chrono::Utc>,
    ) -> Result<Option<(String, String, crate::db::Report)>, RunError> {
        let Some(terminal) = params["terminal"].as_str() else {
            return Ok(None);
        };
        let Some(run) = self
            .live_runs()?
            .into_iter()
            .find(|r| r.terminal.as_deref() == Some(terminal))
        else {
            return Ok(None);
        };
        let Some((kind, summary)) = pinrail_runtime::adapter(&run.agent).and_then(|a| {
            a.notification(
                params["title"].as_str(),
                params["body"].as_str().unwrap_or(""),
            )
        }) else {
            return Ok(None);
        };
        let Some((agent, session)) = run.session else {
            return Ok(None);
        };
        let report = crate::db::Report {
            event: crate::db::ReportEvent::NeedsInput {
                kind: kind.as_str().to_string(),
                tool: None,
                summary,
            },
            at: now,
            process: run.process,
            origin: Default::default(),
            transcript_path: None,
            agent_turn: None,
            cut: false,
            source: crate::db::Source::Host,
        };
        Ok(Some((agent, session, report)))
    }

    pub fn exited(&self, params: &Value) -> Result<Option<RunRow>, RunError> {
        let Some(terminal) = params["terminal"].as_str() else {
            return Ok(None);
        };
        let mut spawns = self.spawns();
        let Some(run) = self
            .live_runs()?
            .into_iter()
            .find(|r| r.terminal.as_deref() == Some(terminal))
        else {
            // the exit of a terminal whose spawn has not answered yet is
            // kept for the run it turns out to be
            if !spawns.running.is_empty() {
                spawns.exits.insert(terminal.to_string(), params.clone());
            }
            return Ok(None);
        };
        drop(spawns);
        let signal = signal_of(params);
        let reason = if params["reason"] == "stopped" {
            "stopped"
        } else {
            exit_reason(&run, params["code"].as_i64(), signal.as_deref())
        };
        self.end(&run.id, reason, params["code"].as_i64(), signal.as_deref())
    }

    /// Marks that the host's terminals are about to be listed, for
    /// [`Self::reconcile`] with that list.
    pub fn before_listing(&self) -> u64 {
        let mut spawns = self.spawns();
        spawns.listings += 1;
        spawns.listings
    }

    /// Brings the runs in line with the terminals the host listed after
    /// `listing`, the mark of [`Self::before_listing`]: a starting run the
    /// host spawned is running, a run whose terminal exited or is gone
    /// ends, and a terminal whose `run` label names a run of this host that
    /// is no longer live is to be stopped. A run being spawned right now is left alone, and so is one
    /// whose spawn the host answered after the mark, which the list may
    /// not have.
    pub fn reconcile(
        &self,
        host: &str,
        boot: Option<String>,
        terminals: &Value,
        listing: u64,
    ) -> Result<Reconciled, RunError> {
        let terminals = terminals.as_array().cloned().unwrap_or_default();
        let by_run: HashMap<&str, &Value> = terminals
            .iter()
            .filter_map(|t| Some((t["labels"]["run"].as_str()?, t)))
            .collect();
        let by_id: HashMap<&str, &Value> = terminals
            .iter()
            .filter_map(|t| Some((t["terminal"].as_str()?, t)))
            .collect();
        // the runs and their spawns read under one lock: a run is recorded
        // and its spawn's answer is recorded under it
        let (runs, spawning) = {
            let mut spawns = self.spawns();
            let every = self.live_runs()?;
            spawns
                .answered
                .retain(|id, _| every.iter().any(|run| run.id == *id));
            let runs: Vec<RunRow> = every.into_iter().filter(|r| r.host == host).collect();
            let mut spawning = spawns.running.clone();
            spawning.extend(
                spawns
                    .answered
                    .iter()
                    .filter(|(_, listings)| **listings >= listing)
                    .map(|(id, _)| id.clone()),
            );
            (runs, spawning)
        };
        // a host in a new boot of its computer: its agents ended with it
        let restarted = match (&boot, self.db.host_boot(host)?) {
            (Some(now), Some(before)) => *now != before,
            _ => false,
        };
        let mut done = Reconciled::default();
        let mut live: HashSet<String> = HashSet::new();
        for run in runs {
            if spawning.contains(&run.id) {
                live.insert(run.id);
                continue;
            }
            let found = match &run.terminal {
                Some(terminal) => by_id.get(terminal.as_str()),
                None => by_run.get(run.id.as_str()),
            };
            let Some(found) = found else {
                let reason = if run.terminal.is_some() {
                    if restarted { "restart" } else { "host_lost" }
                } else {
                    // the spawn never reached the host
                    "start_failed"
                };
                done.ended.extend(self.end(&run.id, reason, None, None)?);
                continue;
            };
            if run.terminal.is_none() {
                let terminal = found["terminal"].as_str().unwrap_or_default();
                self.spawned(&run.id, terminal, process_of(found))?;
            }
            if let Some(exit) = found.get("exit") {
                let signal = signal_of(exit);
                done.ended.extend(self.end(
                    &run.id,
                    exit_reason(&run, exit["code"].as_i64(), signal.as_deref()),
                    exit["code"].as_i64(),
                    signal.as_deref(),
                )?);
            } else {
                live.insert(run.id);
            }
        }
        // only the terminals of this host's own runs: another computer
        // paired with a server, or the same server added under another
        // name, runs agents there that this core does not know. This
        // computer's host can be a server too, for the computers that
        // reach it over SSH, so an unknown run is this core's only when
        // its terminal names this core, or names none, as before terminals
        // named their core, on this computer's host.
        let mut orphans = Vec::new();
        for terminal in terminals.iter().filter(|t| t.get("exit").is_none()) {
            let Some(run) = terminal["labels"]["run"].as_str() else {
                continue;
            };
            if live.contains(run) {
                continue;
            }
            let ours = match self.db.run(run)? {
                Some(row) => row.host == host,
                None => match terminal["labels"]["core"].as_str() {
                    Some(core) => core == self.owner(),
                    None => host == super::LOCAL,
                },
            };
            if ours && let Some(id) = terminal["terminal"].as_str() {
                orphans.push(id.to_string());
            }
        }
        done.orphans = orphans;
        if let Some(boot) = boot {
            self.db.set_host_boot(host, &boot)?;
        }
        Ok(done)
    }

    /// The runs a restart of the computer ended, whose sessions were not
    /// resumed since, unless the person dismissed them, each with its
    /// session's title.
    pub fn restarted(&self) -> Result<Vec<(RunRow, Option<String>)>, RunError> {
        Ok(self.titled(self.db.restarted_runs(LOCAL)?))
    }

    /// Hides the runs [`Self::restarted`] lists until the next restart.
    pub fn dismiss_restart(&self) -> Result<(), RunError> {
        Ok(self.db.dismiss_restart(LOCAL, Utc::now())?)
    }

    /// Forgets the tokens of runs that ended more than 5 minutes ago.
    pub fn forget_tokens(&self) -> Result<usize, RunError> {
        Ok(self.db.forget_run_tokens(Utc::now())?)
    }

    /// The last `lines` lines a run's terminal showed, from the host,
    /// which keeps an ended terminal for a day.
    pub async fn output(&self, id: &str, lines: usize) -> Result<String, RunError> {
        let run = self
            .db
            .run(id)?
            .ok_or_else(|| RunError::NotFound(format!("run {id}")))?;
        let terminal = run
            .terminal
            .ok_or_else(|| RunError::NotFound(format!("the terminal of run {id}")))?;
        let link = self.ready_link(&run.host).ok_or(RunError::HostOffline)?;
        let reply = match link
            .call(
                "terminal.text",
                json!({ "terminal": terminal, "lines": lines }),
            )
            .await
        {
            Ok(reply) => reply,
            Err(HostError::Refused { message, .. }) => return Err(RunError::NotFound(message)),
            Err(_) => return Err(RunError::HostOffline),
        };
        Ok(last_lines(reply["text"].as_str().unwrap_or(""), lines))
    }

    /// A run's screen as a paint any emulator reads, with its size: the
    /// screen it ended with, once it has, while the host keeps it.
    pub async fn screen(&self, id: &str) -> Result<Value, RunError> {
        let run = self
            .db
            .run(id)?
            .ok_or_else(|| RunError::NotFound(format!("run {id}")))?;
        let terminal = run
            .terminal
            .ok_or_else(|| RunError::NotFound(format!("the terminal of run {id}")))?;
        let link = self.ready_link(&run.host).ok_or(RunError::HostOffline)?;
        match link
            .call("terminal.screen", json!({ "terminal": terminal }))
            .await
        {
            Ok(reply) => Ok(json!({
                "paint": reply["paint"],
                "cols": reply["cols"],
                "rows": reply["rows"],
            })),
            Err(HostError::Refused { message, .. }) => Err(RunError::NotFound(message)),
            Err(_) => Err(RunError::HostOffline),
        }
    }

    /// The agents Pinrail can start as the host last found them, with
    /// when it looked, and whether it should look again: on `refresh`,
    /// after a start found an agent missing, or after an hour. Only the
    /// first request, with nothing found yet, waits for the host.
    pub async fn startable(&self, refresh: bool) -> Result<(Value, bool), RunError> {
        if self.lock_startable().found.is_none() {
            self.check_startable(None).await?;
        }
        let (found, checked_at, stale, begun) = {
            let cache = self.lock_startable();
            let (found, at) = cache.found.clone().ok_or(RunError::HostOffline)?;
            (found, at, cache.stale, cache.begun.unwrap_or(at))
        };
        // a check that began since covers what made it due
        let due = refresh || stale || Utc::now() - begun > STARTABLE_FOR;
        let by_use = self.agents_by_use()?;
        let home = crate::config::home_dir();
        let reports = |id: &str| reports(home.as_deref(), id);
        let connected = |id: &str| connected(home.as_deref(), id);
        let agents = startable_list(&startable_agents(), &found, &by_use, &reports, &connected);
        Ok((
            json!({ "agents": agents, "checked_at": crate::reviews::iso(checked_at) }),
            due,
        ))
    }

    /// Asks the host which agents' programs it finds, and keeps the
    /// answer with when the check began. Checks run one at a time; one
    /// asked for at `since` is skipped when another began after it, and
    /// one without `since` when there is any answer.
    pub async fn check_startable(&self, since: Option<DateTime<Utc>>) -> Result<(), RunError> {
        let _one = self.checking_startable.lock().await;
        // a check asked for from now on waits for one that begins after it
        self.startable_waiting
            .store(false, std::sync::atomic::Ordering::SeqCst);
        // with no `since`, any answer will do: one that came while this
        // waited for the check before it
        let done = match (since, &self.lock_startable().found) {
            (_, None) => false,
            (None, Some(_)) => true,
            (Some(since), Some((_, at))) => *at >= since,
        };
        if done {
            return Ok(());
        }
        let began = Utc::now();
        {
            let mut cache = self.lock_startable();
            cache.stale = false;
            cache.begun = Some(began);
        }
        let found = self.find_startable().await;
        let mut cache = self.lock_startable();
        match found {
            Ok(found) => {
                cache.found = Some((found, began));
                Ok(())
            }
            Err(error) => {
                // the next request tries again
                cache.stale = true;
                Err(error)
            }
        }
    }

    /// What the host finds of each agent's program now.
    async fn find_startable(&self) -> Result<Vec<Value>, RunError> {
        let agents = startable_agents();
        let link = self.ready_link(LOCAL).ok_or(RunError::HostOffline)?;
        let names: Vec<&str> = agents.iter().map(|a| a.program.as_str()).collect();
        let mut params = json!({ "names": names });
        if let Some(path) = self.run_path() {
            params["path"] = json!(path);
        }
        match link.call("programs.find", params).await {
            Ok(reply) => Ok(reply["programs"].as_array().cloned().unwrap_or_default()),
            Err(HostError::Refused { message, .. }) => Err(RunError::StartFailed(message)),
            Err(_) => Err(RunError::HostOffline),
        }
    }

    /// The `PATH` the config gives every run, over the host's.
    pub(super) fn run_path(&self) -> Option<&str> {
        // Windows names it Path as often as PATH
        self.run_env
            .iter()
            .find(|(name, _)| {
                if cfg!(windows) {
                    name.eq_ignore_ascii_case("PATH")
                } else {
                    name.as_str() == "PATH"
                }
            })
            .map(|(_, path)| path.as_str())
    }

    /// The agents by their sessions of the last [`PREFERRED_OVER`], as
    /// counted at most [`STARTABLE_FOR`] ago or since the last start.
    fn agents_by_use(&self) -> Result<Vec<String>, RunError> {
        let now = Utc::now();
        if let Some((agents, at)) = &self.lock_startable().by_use
            && now - *at < STARTABLE_FOR
        {
            return Ok(agents.clone());
        }
        let agents = self.db.agents_by_use(now - PREFERRED_OVER)?;
        self.lock_startable().by_use = Some((agents.clone(), now));
        Ok(agents)
    }

    fn lock_startable(&self) -> std::sync::MutexGuard<'_, Startable> {
        self.startable.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The desktop session's variables for a terminal on `host`: none on a
    /// server, as the session is this computer's.
    pub(crate) fn session_env(&self, host: &str) -> BTreeMap<String, String> {
        if host == LOCAL {
            self.session_env.clone()
        } else {
            BTreeMap::new()
        }
    }

    /// The link to `host`, when the host is connected.
    pub(crate) fn ready_link(&self, host: &str) -> Option<HostLink> {
        self.link(host)
            .filter(|link| matches!(link.state(), HostState::Ready { .. }))
    }

    /// Stops the session's live runs, if Pinrail runs it, without waiting
    /// for them to end. `by` is the session whose agent stops them, rather
    /// than the person.
    pub async fn stop_session(
        &self,
        agent: &str,
        session: &str,
        by: Option<&(String, String)>,
    ) -> Result<(), RunError> {
        let key = (agent.to_string(), session.to_string());
        for run in self.live_runs()? {
            if run.session.as_ref() == Some(&key) {
                self.stop_by(&run.id, false, by).await?;
            }
        }
        Ok(())
    }

    /// Stops the live runs of the sessions of `repo`, as before the
    /// repository is deleted.
    pub async fn stop_repo(&self, repo: &str) -> Result<(), RunError> {
        for (agent, session) in self.db.live_sessions_in_repo(repo)? {
            self.stop_session(&agent, &session, None).await?;
        }
        Ok(())
    }

    /// The runs live on this computer, with the title of each one's
    /// session, for the quit dialog.
    pub fn live(&self) -> Result<Vec<(RunRow, Option<String>)>, RunError> {
        Ok(self.titled(self.live_runs()?))
    }

    /// Each run with the title of its session, if it has one.
    fn titled(&self, runs: Vec<RunRow>) -> Vec<(RunRow, Option<String>)> {
        let now = Utc::now();
        runs.into_iter()
            .map(|run| {
                let title = run
                    .session
                    .as_ref()
                    .and_then(|(agent, id)| self.db.session(agent, id, now).ok().flatten()?.title);
                (run, title)
            })
            .collect()
    }

    /// Stops every live run, as quitting with `/runtime/on_quit` at
    /// `stop` does, without waiting for them to end. Every run is asked
    /// to stop even when one of them fails, and the first error is
    /// returned.
    pub async fn stop_all(&self) -> Result<(), RunError> {
        let mut failed = None;
        for run in self.live_runs()? {
            if let Err(error) = self.stop(&run.id, false).await {
                failed.get_or_insert(error);
            }
        }
        failed.map_or(Ok(()), Err)
    }

    /// Stops everything that runs on the server `host`, the agents and the
    /// person's own terminals, and waits until each has ended.
    pub async fn stop_host(&self, host: &str) -> Result<(), String> {
        const OFFLINE: &str = "The connection to the host dropped.";
        let deadline = tokio::time::Instant::now() + STOP_HOST_FOR;
        let mut asked = std::collections::HashSet::new();
        loop {
            let link = self.ready_link(host).ok_or(OFFLINE)?;
            let runs = self
                .db
                .runs(&RunFilters {
                    live: Some(true),
                    host: Some(host.to_string()),
                    ..RunFilters::default()
                })
                .map_err(|e| e.to_string())?;
            // a run without a terminal yet is not in the host's list
            for run in runs.iter().filter(|run| run.terminal.is_none()) {
                self.end(&run.id, "stopped", None, None)
                    .map_err(|_| "An agent that was starting could not be stopped.")?;
            }
            let listed = link
                .call("terminal.list", json!({}))
                .await
                .map_err(|_| OFFLINE)?;
            let live: Vec<&str> = listed
                .as_array()
                .into_iter()
                .flatten()
                .filter(|t| t["ended_at"].is_null())
                .filter_map(|t| t["terminal"].as_str())
                .collect();
            if live.is_empty() && runs.is_empty() {
                return Ok(());
            }
            if tokio::time::Instant::now() >= deadline {
                return Err("The agents and terminals on the host did not stop in time.".into());
            }
            for terminal in live {
                if asked.insert(terminal.to_string()) {
                    // one that ended meanwhile is refused, and leaves the list
                    let _ = link
                        .call(
                            "terminal.stop",
                            json!({"terminal": terminal, "grace_ms": STOP_GRACE_MS}),
                        )
                        .await;
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
    }

    /// The live runs on every host.
    fn live_runs(&self) -> Result<Vec<RunRow>, RunError> {
        Ok(self.db.runs(&RunFilters {
            live: Some(true),
            ..RunFilters::default()
        })?)
    }

    fn spawns(&self) -> std::sync::MutexGuard<'_, Spawns> {
        self.spawns.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn spawned(
        &self,
        run: &str,
        terminal: &str,
        process: Option<(i64, String)>,
    ) -> Result<Option<RunRow>, RunError> {
        Ok(self
            .db
            .run_spawned(run, terminal, process)?
            .map(|(row, (event, attrs))| {
                self.bus
                    .publish(Notice::new(event, crate::events::RUN_STARTED, &attrs));
                row
            }))
    }

    fn end(
        &self,
        run: &str,
        reason: &str,
        code: Option<i64>,
        signal: Option<&str>,
    ) -> Result<Option<RunRow>, RunError> {
        Ok(self
            .db
            .end_run(run, reason, code, signal, Utc::now())?
            .map(|(row, (event, attrs))| {
                self.bus
                    .publish(Notice::new(event, crate::events::RUN_ENDED, &attrs));
                row
            }))
    }
}

/// Why a run whose agent exited on its own ended: `resume_failed` for a
/// resumed agent that exited with an error within 3 seconds, as when its
/// session can no longer be resumed, and `exited` otherwise.
fn exit_reason(run: &RunRow, code: Option<i64>, signal: Option<&str>) -> &'static str {
    let failed = code.is_some_and(|c| c != 0) || signal.is_some();
    let soon = crate::reviews::parse_datetime(&run.started_at)
        .is_some_and(|at| Utc::now() - at < RESUME_FAILS_WITHIN);
    if run.kind == "resume" && failed && soon {
        "resume_failed"
    } else {
        "exited"
    }
}

/// The signal that ended a terminal, from the number its host gives: its
/// name, such as `KILL`, or the number for one that computers number
/// differently.
fn signal_of(exit: &Value) -> Option<String> {
    let number = exit["signal"].as_i64()?;
    let name = match number {
        1 => "HUP",
        2 => "INT",
        3 => "QUIT",
        4 => "ILL",
        5 => "TRAP",
        6 => "ABRT",
        8 => "FPE",
        9 => "KILL",
        11 => "SEGV",
        13 => "PIPE",
        14 => "ALRM",
        15 => "TERM",
        _ => return Some(number.to_string()),
    };
    Some(name.to_string())
}

/// The agent process a spawn reply or a listed terminal names: its pid and
/// its start time.
fn process_of(terminal: &Value) -> Option<(i64, String)> {
    Some((
        terminal["pid"].as_i64()?,
        terminal["process_started"].as_str()?.to_string(),
    ))
}

/// 32 random bytes, in hex.
fn new_token() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("the operating system's random numbers");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A random UUID, version 4, for a session whose id Pinrail chooses.
fn new_uuid() -> String {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).expect("the operating system's random numbers");
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    )
}

/// The last `n` lines of `text` that are not blank at its end.
fn last_lines(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.trim_end().lines().map(str::trim_end).collect();
    lines[lines.len().saturating_sub(n)..].join("\n")
}

/// How long what the host found of the agents counts as current.
const STARTABLE_FOR: chrono::TimeDelta = chrono::TimeDelta::hours(1);

/// How far back the sessions go that choose the preferred agent.
const PREFERRED_OVER: chrono::TimeDelta = chrono::TimeDelta::days(30);

/// What the host last found of the agents' programs, and the agents by
/// their recent sessions.
#[derive(Debug, Default)]
pub(super) struct Startable {
    /// Its answer, in the order of [`startable_agents`], and when the
    /// check that gave it began.
    found: Option<(Vec<Value>, DateTime<Utc>)>,
    /// A start found an agent missing since, so the answer is out of date.
    stale: bool,
    /// When the latest check began, which may still run.
    begun: Option<DateTime<Utc>>,
    /// The agents by their recent sessions, and when they were counted.
    by_use: Option<(Vec<String>, DateTime<Utc>)>,
}

/// An agent Pinrail can start: its program, and whether Pinrail chooses
/// its session's id. An agent that chooses its own tells Pinrail only
/// through its hooks.
struct StartableAgent {
    spec: &'static pinrail_runtime::AgentSpec,
    program: String,
    names_session: bool,
}

/// Every agent Pinrail can start, in Settings' order.
fn startable_agents() -> Vec<StartableAgent> {
    pinrail_runtime::all()
        .iter()
        .filter_map(|spec| {
            let plan =
                pinrail_runtime::adapter(spec.id)?.start(&pinrail_runtime::StartRequest {
                    task: None,
                    extra_args: &[],
                    session_id: "00000000-0000-4000-8000-000000000000",
                })?;
            Some(StartableAgent {
                spec,
                program: plan.argv.first()?.clone(),
                names_session: plan.session.is_some(),
            })
        })
        .collect()
}

/// Whether the agent's hooks report its status on this computer: Pinrail's
/// hooks are in its file, whatever version wrote them. `None` for an agent
/// whose hooks Pinrail does not install, or with no home folder.
fn reports(home: Option<&std::path::Path>, id: &str) -> Option<bool> {
    use pinrail_runtime::integration::{HookState, file_state};
    let plan = pinrail_runtime::adapter(id)?.integration(home?, &|key| std::env::var(key).ok())?;
    Some(matches!(
        file_state(&plan),
        HookState::Current | HookState::Outdated | HookState::Modified
    ))
}

/// Whether the agent is connected to Pinrail on this computer, as
/// Settings › Agents shows it: Pinrail's skill or hooks are there.
fn connected(home: Option<&std::path::Path>, id: &str) -> bool {
    let env = |key: &str| std::env::var(key).ok();
    match (home, pinrail_runtime::connector(id)) {
        (Some(home), Some(agent)) => agent.connected(home, &env),
        _ => false,
    }
}

/// What connecting the agent installs for its status: `hooks` or `extension`, or
/// `None` for an agent it installs nothing for. The kind is the adapter's,
/// whatever the home folder.
fn installs(id: &str) -> Option<&'static str> {
    pinrail_runtime::adapter(id)?
        .integration(std::path::Path::new("/"), &|_| None)
        .map(|integration| integration.kind.as_str())
}

/// The agents Pinrail can start, from what the host found of their
/// programs. The installed agent first in `by_use`, the agents by their
/// recent sessions, is the preferred one.
fn startable_list(
    agents: &[StartableAgent],
    found: &[Value],
    by_use: &[String],
    reports: &dyn Fn(&str) -> Option<bool>,
    connected: &dyn Fn(&str) -> bool,
) -> Vec<Value> {
    let installed = |i: usize| found.get(i).is_some_and(|one| one["path"].is_string());
    let preferred = by_use.iter().find_map(|id| {
        let i = agents.iter().position(|a| a.spec.id == id.as_str())?;
        installed(i).then_some(i)
    });
    agents
        .iter()
        .enumerate()
        .map(|(i, agent)| {
            let one = found.get(i).unwrap_or(&Value::Null);
            json!({
                "id": agent.spec.id,
                "name": agent.spec.label,
                "program": agent.program,
                "installed": installed(i),
                "version": one["version"],
                "preferred": preferred == Some(i),
                "names_session": agent.names_session,
                "reports": reports(agent.spec.id),
                "connected": connected(agent.spec.id),
                "installs": installs(agent.spec.id),
            })
        })
        .collect()
}

/// Has the server's host make the folder of a chat there, unless it is
/// there, and returns its path.
async fn server_chat_folder(
    link: &HostLink,
    agent: &str,
    session: &str,
) -> Result<String, RunError> {
    let made = link
        .call(
            "machine.chat",
            serde_json::json!({ "agent": agent, "session": session }),
        )
        .await
        .map_err(|error| match error {
            // a host from before chats
            HostError::Refused { code, .. } if code == "unsupported" => RunError::invalid(
                "host",
                "The Pinrail on this host is too old to start a chat. Choose Reinstall Pinrail in its menu in Settings › Hosts",
            ),
            error => RunError::StartFailed(format!("the host could not make the chat's folder: {error}")),
        })?;
    made["path"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| RunError::StartFailed("the host named no folder for the chat".into()))
}

/// Makes the folder of a chat, unless it is there.
fn make_chat_folder(folder: &str) -> Result<(), RunError> {
    std::fs::create_dir_all(folder)
        .map_err(|e| RunError::invalid("chat", format!("Pinrail could not make its folder: {e}")))
}

/// The arguments with which the agent trusts a chat's `folder` without
/// asking the person; none for any other session.
fn trust_args(agent: &dyn pinrail_runtime::Agent, chat: bool, folder: &str) -> Vec<String> {
    if chat {
        agent.trust_args(folder)
    } else {
        Vec::new()
    }
}

/// The git checkout `folder` is in, read off the async threads, since git
/// runs as a process.
async fn checkout_of(folder: &str) -> Option<pinrail_runtime::checkout::Checkout> {
    let folder = std::path::PathBuf::from(folder);
    tokio::task::spawn_blocking(move || pinrail_runtime::checkout::of(&folder))
        .await
        .ok()
        .flatten()
}

/// A path as a shell would read it: quoted when it has a space or a
/// character a shell treats specially, as the window quotes the paths of
/// a message's files (`lib/shell.ts`).
fn quote_path(path: &str) -> String {
    if cfg!(windows) {
        let plain = path
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || ".:\\/~+-".contains(c));
        return if plain {
            path.to_string()
        } else {
            format!("\"{path}\"")
        };
    }
    let plain = path
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || "@%+=:,./-".contains(c));
    if plain {
        path.to_string()
    } else {
        format!("'{}'", path.replace('\'', "'\\''"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agents() -> Vec<StartableAgent> {
        [("claude-code", true), ("codex", false)]
            .iter()
            .map(|(id, names_session)| StartableAgent {
                spec: pinrail_runtime::find(id).unwrap(),
                program: id.to_string(),
                names_session: *names_session,
            })
            .collect()
    }

    #[test]
    fn the_output_is_its_last_lines_without_the_blank_end() {
        let text = "one\ntwo  \nthree\n\n   \n";
        assert_eq!(last_lines(text, 2), "two\nthree");
        assert_eq!(last_lines(text, 20), "one\ntwo\nthree");
        assert_eq!(last_lines("", 20), "");
    }

    #[test]
    fn the_list_says_what_the_host_found() {
        let found = [
            json!({"name": "claude", "path": "/bin/claude", "version": "2.1.325"}),
            json!({"name": "codex", "path": null, "version": null}),
        ];
        let reports = |id: &str| (id == "codex").then_some(false);
        let by_use = ["codex".to_string(), "claude-code".to_string()];
        let connected = |id: &str| id == "claude-code";
        let list = startable_list(&agents(), &found, &by_use, &reports, &connected);
        assert_eq!(list[0]["installed"], true);
        assert_eq!(list[0]["version"], "2.1.325");
        assert_eq!(list[1]["installed"], false);
        // Codex has more sessions, but is not installed
        assert_eq!(list[0]["preferred"], true);
        assert_eq!(list[1]["preferred"], false);
        // an agent that chooses its own session's id needs its hooks on
        assert_eq!(list[0]["names_session"], true);
        assert_eq!(list[1]["names_session"], false);
        assert_eq!(list[1]["reports"], false);
        assert_eq!(list[0]["reports"], Value::Null);
        assert_eq!(list[0]["connected"], true);
        assert_eq!(list[1]["connected"], false);
    }
}
