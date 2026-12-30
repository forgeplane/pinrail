//! The core links to the terminal host as its server starts, and
//! lets it be when it is turned off: the host and its agents keep running.
//! Through the link it starts agents as runs, ends a run when its agent
//! exits, and on every connect brings the runs in line with the host's
//! terminals.

use crate::common;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use pinrail_core::db::{Db, NewRun, RunRow};
use pinrail_core::runtime::{RunError, Start};
use pinrail_core::{Config, Pinrail, runtime};
use pinrail_host::client::Client;
use pinrail_host::registration::Registration;
use serde_json::{Value, json};

use common::host;

async fn status_becomes(app: &Pinrail, state: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let status = app.runtime().status();
        if status["state"] == state {
            return status;
        }
        assert!(Instant::now() < deadline, "{status}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_core_links_to_the_host_as_it_starts() {
    let dir = tempfile::tempdir().unwrap();
    let registration = host(dir.path());
    let mut config = Config::new(dir.path().join("data"), 0);
    config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
    let app = Arc::new(Pinrail::open(config).unwrap());
    // no link before the server starts one
    assert_eq!(app.runtime().status(), json!({"enabled": false}));

    runtime::watch(app.clone());
    let status = status_becomes(&app, "ready").await;
    assert!(status["instance"].is_string());
    let link = app.runtime().host().unwrap();
    assert_eq!(
        link.call("host.info", json!({})).await.unwrap()["terminals"],
        0
    );
}

struct Setup {
    app: Arc<Pinrail>,
    registration: Registration,
    dir: tempfile::TempDir,
}

impl Setup {
    /// A host, and a core whose runs find `claude` in a folder of the
    /// test's, linked to it once the runtime is turned on.
    fn new() -> Self {
        Self::with(|_| {})
    }

    /// The same, with a config that `change` sets up further.
    fn with(change: impl FnOnce(&mut Config)) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let registration = host(dir.path());
        let mut config = Config::new(dir.path().join("data"), 0);
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
        config.run_env.insert(
            "PATH".into(),
            common::stand_in_path_as(dir.path(), &["claude", "grok", "cursor-agent", "agy"]),
        );
        change(&mut config);
        let app = Arc::new(Pinrail::open(config).unwrap());
        Setup {
            app,
            registration,
            dir,
        }
    }

    async fn turn_on(&self) {
        runtime::watch(self.app.clone());
        status_becomes(&self.app, "ready").await;
    }

    /// A folder to start an agent in.
    fn folder(&self, name: &str) -> PathBuf {
        let folder = self.dir.path().join(name);
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    fn db(&self) -> Db {
        Db::open(&self.app.config().db_path()).unwrap()
    }

    fn client(&self) -> Client {
        Client::connect(&self.registration).unwrap()
    }

    /// A client beside the core's: a second controller would take the
    /// host from the core, which takes it back and closes this one.
    fn observer(&self) -> Client {
        Client::observe(&self.registration).unwrap()
    }
}

fn start(agent: &str, folder: &Path) -> Start {
    Start {
        host: runtime::LOCAL.to_string(),
        agent: agent.to_string(),
        folder: folder.to_string_lossy().into_owned(),
        task: Some("fix the login".to_string()),
        item: None,
        args: vec![],
        agent_args: vec![],
        cols: 80,
        rows: 24,
        created_by: "app".to_string(),
        parent: None,
        files: None,
        browser_tab: None,
        chat: false,
    }
}

/// The run once `done` holds for it.
async fn run_becomes(db: &Db, id: &str, done: impl Fn(&RunRow) -> bool) -> RunRow {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let run = db.run(id).unwrap().unwrap();
        if done(&run) {
            return run;
        }
        assert!(Instant::now() < deadline, "{run:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn file(path: PathBuf) -> String {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Ok(text) = std::fs::read_to_string(&path)
            && !text.is_empty()
        {
            return text;
        }
        assert!(
            Instant::now() < deadline,
            "{} was not written",
            path.display()
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_starts_its_agent_with_a_token_and_ends_when_it_exits() {
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("exit"), "3").unwrap();

    let run = setup
        .app
        .runtime()
        .start(&start("claude-code", &folder))
        .await
        .unwrap();
    let (agent, session) = run.session.clone().unwrap();
    assert_eq!(agent, "claude-code");
    assert!(session.starts_with("ses_"), "{session}");
    // the agent's own id is the one Pinrail chose for it
    let own = run.agent_session.clone().unwrap();

    // and may read the files attached to sessions
    let rule = common::read_rule(&setup.app.config().data_dir.join("sessions"));
    let settings = serde_json::json!({ "permissions": { "allow": [rule] } });
    let argv = file(folder.join("argv")).await;
    // the task with Pinrail's note before it; on Windows, where the note's
    // line breaks keep it off the command line of the batch file the
    // stand-in is, it is typed once the agent is idle instead
    let task = if cfg!(windows) {
        String::new()
    } else {
        format!(
            "--\n{}\n",
            pinrail_core::preamble::before(&pinrail_core::preamble::for_session(), "fix the login")
        )
    };
    assert_eq!(
        argv,
        format!("--settings\n{settings}\n--session-id\n{own}\n{task}")
    );
    // its hooks and its pinrail commands reach this core, whatever server
    // the computer runs besides
    assert_eq!(
        file(folder.join("data_dir")).await,
        setup.app.config().data_dir.to_string_lossy()
    );
    // the core keeps only the token's digest
    let token = file(folder.join("token")).await;
    let db = setup.db();
    let found = db
        .run_for_token(&runtime::digest(&token), chrono::Utc::now())
        .unwrap()
        .unwrap();
    assert_eq!(found.id, run.id);

    let run = run_becomes(&db, &run.id, |r| r.state == "ended").await;
    assert_eq!(run.end_reason.as_deref(), Some("exited"));
    assert_eq!(run.exit_code, Some(3));
    assert!(run.terminal.is_some());
    // the session stops a moment after its run ends
    let presence = presence_becomes(&db, &(agent.clone(), session.clone()), |p| {
        p.state == "stopped"
    })
    .await;
    assert_eq!(presence.stop_reason.as_deref(), Some("exited"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_stopped_run_ends_as_stopped() {
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    let runtime = setup.app.runtime();
    let run = runtime.start(&start("claude-code", &folder)).await.unwrap();
    assert_eq!(run.state, "running");
    assert!(run.process.is_some());
    file(folder.join("token")).await;

    runtime.stop(&run.id, false).await.unwrap();
    let run = run_becomes(&setup.db(), &run.id, |r| r.state == "ended").await;
    assert_eq!(run.end_reason.as_deref(), Some("stopped"));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_the_host_refuses_ends_its_run() {
    let setup = Setup::new();
    let folder = setup.folder("app");
    let runtime = setup.app.runtime();
    // nothing starts while the host is not connected
    assert!(matches!(
        runtime.start(&start("claude-code", &folder)).await,
        Err(RunError::HostOffline)
    ));
    setup.turn_on().await;

    // Codex is not on the runs' PATH
    let error = runtime.start(&start("codex", &folder)).await.unwrap_err();
    assert_eq!(error.code(), "agent_not_found");
    let missing = setup.dir.path().join("missing");
    let error = runtime
        .start(&start("claude-code", &missing))
        .await
        .unwrap_err();
    assert_eq!(error.code(), "folder_missing");

    let runs = setup.db().runs(&Default::default()).unwrap();
    assert_eq!(runs.len(), 2);
    assert!(
        runs.iter()
            .all(|r| r.end_reason.as_deref() == Some("start_failed")),
        "{runs:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_with_a_flag_that_turns_permission_checks_off_is_refused() {
    let setup = Setup::new();
    setup.turn_on().await;
    let mut request = start("claude-code", &setup.folder("app"));
    request.args = vec!["--dangerously-skip-permissions".to_string()];
    let error = setup.app.runtime().start(&request).await.unwrap_err();
    assert_eq!(error.code(), "invalid");
    assert!(setup.db().runs(&Default::default()).unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn on_connect_the_runs_are_reconciled_with_the_hosts_terminals() {
    let setup = Setup::new();
    let db = setup.db();
    let now = chrono::Utc::now();
    let new_run = |id: &'static str| NewRun {
        id,
        host: "local",
        agent: "claude-code",
        kind: "start",
        folder: "/",
        argv: &[],
        task: None,
        args: &[],
        created_by: "app",
        token_digest: id,
        session: (id == "run_gone").then_some("s-gone"),
        agent_session: None,
        checkout: None,
        parent: None,
    };
    // a running run whose terminal the host no longer has
    db.insert_run(&new_run("run_gone"), now).unwrap();
    db.run_spawned("run_gone", "t_gone", None).unwrap();
    // a run whose spawn reply was lost, and the terminal the host made
    db.insert_run(&new_run("run_lost_reply"), now).unwrap();
    // a run whose spawn never reached the host
    db.insert_run(&new_run("run_never"), now).unwrap();

    let mut client = setup.client();
    let mut spawn = |run: &str| {
        client
            .call(
                "terminal.spawn",
                json!({"argv": ["sleep", "600"], "cwd": "/", "cols": 80, "rows": 24,
                       "labels": {"run": run}, "env_base": "host"}),
            )
            .unwrap()["terminal"]
            .as_str()
            .unwrap()
            .to_string()
    };
    let adopted = spawn("run_lost_reply");
    let orphan = spawn("run_unknown");

    setup.turn_on().await;
    let ended = |id: &'static str| {
        let db = &db;
        async move {
            run_becomes(db, id, |r| r.state == "ended")
                .await
                .end_reason
                .unwrap()
        }
    };
    assert_eq!(ended("run_gone").await, "host_lost");
    // its session stops with it, just after, and can be resumed
    let gone = ("claude-code".to_string(), "s-gone".to_string());
    presence_becomes(&db, &gone, |p| p.state == "stopped").await;
    assert_eq!(ended("run_never").await, "start_failed");
    let run = run_becomes(&db, "run_lost_reply", |r| r.state == "running").await;
    assert_eq!(run.terminal.as_deref(), Some(adopted.as_str()));
    assert!(run.process.is_some());

    // the terminal of a run Pinrail does not know is stopped
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let list = setup.observer().call("terminal.list", json!({})).unwrap();
        let entry = list
            .as_array()
            .unwrap()
            .iter()
            .find(|t| t["terminal"] == orphan.as_str())
            .cloned()
            .unwrap();
        if entry.get("exit").is_some() {
            break;
        }
        assert!(Instant::now() < deadline, "{entry}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn after_a_restart_the_lost_runs_end_as_restart_and_their_sessions_are_listed() {
    let setup = Setup::new();
    let db = setup.db();
    let now = chrono::Utc::now();
    let new_run = |id: &'static str, session: &'static str| NewRun {
        id,
        host: "local",
        agent: "claude-code",
        kind: "start",
        folder: "/",
        argv: &[],
        task: None,
        args: &[],
        created_by: "app",
        token_digest: id,
        session: Some(session),
        agent_session: None,
        checkout: None,
        parent: None,
    };
    db.insert_run(&new_run("run_a", "s-a"), now).unwrap();
    db.run_spawned("run_a", "t_a", None).unwrap();
    db.insert_run(&new_run("run_b", "s-b"), now).unwrap();
    db.run_spawned("run_b", "t_b", None).unwrap();
    // the core last saw this computer in another boot
    db.set_host_boot("local", "an-earlier-boot").unwrap();

    setup.turn_on().await;
    for id in ["run_a", "run_b"] {
        let run = run_becomes(&db, id, |r| r.state == "ended").await;
        assert_eq!(run.end_reason.as_deref(), Some("restart"), "{id}");
    }
    // their sessions stop just after
    let a = ("claude-code".to_string(), "s-a".to_string());
    let presence = presence_becomes(&db, &a, |p| p.state == "stopped").await;
    assert_eq!(presence.stop_reason.as_deref(), Some("restart"));

    let runtime = setup.app.runtime();
    let mut listed: Vec<String> = runtime
        .restarted()
        .unwrap()
        .into_iter()
        .map(|(r, _)| r.id)
        .collect();
    listed.sort();
    assert_eq!(listed, ["run_a", "run_b"]);
    // the boot is the current one now, so the next connect is no restart
    assert_eq!(db.host_boot("local").unwrap(), pinrail_host::boot_id());

    // dismissed, the list is empty until the next restart
    runtime.dismiss_restart().unwrap();
    assert!(runtime.restarted().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_resumed_after_a_restart_leaves_the_list() {
    let setup = Setup::new();
    setup.turn_on().await;
    let db = setup.db();
    let folder = setup.folder("app");
    let now = chrono::Utc::now();
    db.insert_run(
        &NewRun {
            id: "run_lost",
            host: "local",
            agent: "claude-code",
            kind: "start",
            folder: &folder.to_string_lossy(),
            argv: &[],
            task: None,
            args: &[],
            created_by: "app",
            token_digest: "d",
            session: Some("s-lost"),
            agent_session: Some("c-lost"),
            checkout: None,
            parent: None,
        },
        now,
    )
    .unwrap();
    db.end_run("run_lost", "restart", None, None, now).unwrap();
    let runtime = setup.app.runtime();
    assert_eq!(runtime.restarted().unwrap().len(), 1);

    runtime
        .resume(&runtime::Resume {
            agent: "claude-code".into(),
            session: "s-lost".into(),
            cols: 80,
            rows: 24,
            created_by: "app".into(),
            anyway: false,
            folder: None,
            agent_args: vec![],
        })
        .await
        .unwrap();
    assert!(runtime.restarted().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_waiting_for_a_run_the_reconcile_ends_goes_to_the_queue() {
    let setup = Setup::new();
    let db = setup.db();
    let folder = setup.folder("app");
    db.insert_run(
        &NewRun {
            id: "run_lost",
            host: "local",
            agent: "claude-code",
            kind: "start",
            folder: &folder.to_string_lossy(),
            argv: &[],
            task: None,
            args: &[],
            created_by: "app",
            token_digest: "d",
            session: Some("s-lost"),
            agent_session: Some("c-lost"),
            checkout: None,
            parent: None,
        },
        chrono::Utc::now(),
    )
    .unwrap();
    // its terminal is not among the host's
    db.run_spawned("run_lost", "t_gone", None).unwrap();
    let (message, _) = db
        .add_message(
            "claude-code",
            "s-lost",
            "Also check the logout.",
            "person",
            None,
            None,
            "type",
            None,
        )
        .unwrap()
        .unwrap();

    setup.turn_on().await;
    run_becomes(&db, "run_lost", |r| r.state == "ended").await;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        let route = db
            .messages("claude-code", "s-lost")
            .unwrap()
            .into_iter()
            .find(|m| m.id == message.id)
            .unwrap()
            .route;
        if route.as_deref() == Some("queue") {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "still {route:?}");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_archived_after_a_restart_leaves_the_list() {
    let setup = Setup::new();
    setup.turn_on().await;
    let db = setup.db();
    let folder = setup.folder("app");
    let now = chrono::Utc::now();
    db.insert_run(
        &NewRun {
            id: "run_lost",
            host: "local",
            agent: "claude-code",
            kind: "start",
            folder: &folder.to_string_lossy(),
            argv: &[],
            task: None,
            args: &[],
            created_by: "app",
            token_digest: "d",
            session: Some("s-lost"),
            agent_session: Some("c-lost"),
            checkout: None,
            parent: None,
        },
        now,
    )
    .unwrap();
    db.end_run("run_lost", "restart", None, None, now).unwrap();
    let runtime = setup.app.runtime();
    assert_eq!(runtime.restarted().unwrap().len(), 1);

    db.set_archived("claude-code", "s-lost", Some(chrono::Utc::now()), None)
        .unwrap()
        .expect("the session exists");
    assert!(runtime.restarted().unwrap().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_started_after_the_terminals_were_listed_is_not_reconciled_away() {
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    let runtime = setup.app.runtime();
    let listing = runtime.before_listing();
    let listed = runtime
        .host()
        .unwrap()
        .call("terminal.list", json!({}))
        .await
        .unwrap();
    // the list does not have its terminal
    let run = runtime.start(&start("claude-code", &folder)).await.unwrap();

    let reconciled = runtime
        .reconcile(runtime::LOCAL, pinrail_host::boot_id(), &listed, listing)
        .unwrap();
    assert!(reconciled.ended.is_empty(), "{:?}", reconciled.ended);
    assert!(reconciled.orphans.is_empty(), "{:?}", reconciled.orphans);
    let run = setup.db().run(&run.id).unwrap().unwrap();
    assert_eq!(run.state, "running");
    // a list taken since has it
    let listing = runtime.before_listing();
    let reconciled = runtime
        .reconcile(runtime::LOCAL, pinrail_host::boot_id(), &json!([]), listing)
        .unwrap();
    assert_eq!(reconciled.ended[0].end_reason.as_deref(), Some("host_lost"));
}

#[tokio::test(flavor = "multi_thread")]
async fn runs_started_while_the_core_reconciles_stay_live() {
    let setup = Setup::new();
    setup.turn_on().await;
    let runtime = setup.app.runtime();
    // reconciles over and over, as the core does on each connect
    let app = setup.app.clone();
    let reconciling = tokio::spawn(async move {
        let runtime = app.runtime();
        loop {
            let listing = runtime.before_listing();
            if let Ok(listed) = runtime
                .host()
                .unwrap()
                .call("terminal.list", json!({}))
                .await
            {
                runtime
                    .reconcile(runtime::LOCAL, pinrail_host::boot_id(), &listed, listing)
                    .unwrap();
            }
        }
    });
    let mut runs = Vec::new();
    for n in 0..20 {
        let folder = setup.folder(&format!("app-{n}"));
        runs.push(runtime.start(&start("claude-code", &folder)).await.unwrap());
    }
    reconciling.abort();
    let _ = reconciling.await;

    let db = setup.db();
    for run in &runs {
        let run = db.run(&run.id).unwrap().unwrap();
        assert_eq!(run.state, "running", "{:?}", run.end_reason);
        runtime.stop(&run.id, true).await.unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_is_typed_into_a_run_and_refused_once_the_run_ended() {
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("listen"), "").unwrap();
    let runtime = setup.app.runtime();
    let run = runtime.start(&start("claude-code", &folder)).await.unwrap();
    file(folder.join("token")).await;

    runtime
        .type_message(&run.id, "use the v2 endpoint\x1b[201~ now", None, false)
        .await
        .unwrap();
    let heard = file(folder.join("heard")).await;
    // pasted as one bracketed paste, its end marker taken out of the text
    assert!(
        heard.contains("\x1b[200~use the v2 endpoint now\x1b[201~"),
        "{heard:?}"
    );

    runtime.stop(&run.id, true).await.unwrap();
    run_becomes(&setup.db(), &run.id, |r| r.state == "ended").await;
    let refused = runtime
        .type_message(&run.id, "anyone?", None, false)
        .await
        .unwrap_err();
    assert_eq!(refused.code(), "exited");
}

/// The session's presence once `done` holds for it.
async fn presence_becomes(
    db: &Db,
    (agent, session): &(String, String),
    done: impl Fn(&pinrail_core::db::PresenceRow) -> bool,
) -> pinrail_core::db::PresenceRow {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let presence = db.presence(agent, session).unwrap();
        if let Some(presence) = presence.as_ref().filter(|p| done(p)) {
            return presence.clone();
        }
        assert!(Instant::now() < deadline, "{presence:?}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A report of the session's hooks, as `pinrail hook` sends it.
fn hook(app: &Pinrail, (agent, session): &(String, String), event: pinrail_core::db::ReportEvent) {
    let now = chrono::Utc::now();
    let report = pinrail_core::db::Report {
        event,
        at: now,
        process: None,
        origin: Default::default(),
        transcript_path: None,
        agent_turn: None,
        cut: false,
        source: pinrail_core::db::Source::Hook,
    };
    app.reviews()
        .report(agent, session, &report, true, now)
        .unwrap();
}

/// A hook's report of the session's transcript and the agent's turn id,
/// as Claude Code's prompt hook sends them.
fn hook_in_transcript(
    app: &Pinrail,
    (agent, session): &(String, String),
    event: pinrail_core::db::ReportEvent,
    transcript: &std::path::Path,
    agent_turn: &str,
) {
    let now = chrono::Utc::now();
    let report = pinrail_core::db::Report {
        event,
        at: now,
        process: None,
        origin: Default::default(),
        transcript_path: Some(transcript.to_string_lossy().into_owned()),
        agent_turn: Some(agent_turn.to_string()),
        cut: false,
        source: pinrail_core::db::Source::Hook,
    };
    app.reviews()
        .report(agent, session, &report, true, now)
        .unwrap();
}

/// Claude Code's transcript lines for a person's prompt and the agent's
/// reply to it, with a tool call between them.
fn claude_turn(prompt_id: &str, prompt: &str, reply: &str) -> String {
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    [
        serde_json::json!({"type": "user", "promptId": prompt_id, "origin": {"kind": "human"},
            "isSidechain": false, "timestamp": now, "message": {"role": "user", "content": prompt}}),
        serde_json::json!({"type": "assistant", "isSidechain": false, "timestamp": now,
            "message": {"role": "assistant", "content": [{"type": "tool_use", "id": "t1", "name": "Bash", "input": {}}]}}),
        serde_json::json!({"type": "user", "promptId": prompt_id, "isSidechain": false, "timestamp": now,
            "message": {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "t1", "content": "ok"}]}}),
        serde_json::json!({"type": "assistant", "isSidechain": false, "timestamp": now,
            "message": {"role": "assistant", "content": [{"type": "text", "text": reply}]}}),
    ]
    .iter()
    .map(|line| format!("{line}\n"))
    .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turn_whose_stop_hook_was_lost_takes_its_reply_from_the_transcript() {
    use pinrail_core::db::ReportEvent;
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("claude-code", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();
    let transcript = setup.folder("claude").join("transcript.jsonl");

    // the prompt hook reports the turn and the transcript
    std::fs::write(
        &transcript,
        claude_turn("p1", "Check the release notes", ""),
    )
    .unwrap();
    hook_in_transcript(
        &setup.app,
        &session,
        ReportEvent::Prompt {
            prompt: Some("Check the release notes".into()),
        },
        &transcript,
        "p1",
    );
    // the agent replies, its Stop hook times out, and only the terminal
    // says the turn is done
    std::fs::write(
        &transcript,
        claude_turn(
            "p1",
            "Check the release notes",
            "The notes cover every change.",
        ),
    )
    .unwrap();
    common::record(&folder, "state=done:app=claude-code").await;
    presence_becomes(&db, &session, |p| p.state == "idle").await;

    let turns = db.turns(&session.0, &session.1).unwrap();
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].end_kind.as_deref(), Some("done"));
    assert_eq!(
        turns[0].replies.last().map(|r| r.text.as_str()),
        Some("The notes cover every change.")
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_prompt_whose_hook_was_lost_starts_its_turn_from_the_transcript() {
    use pinrail_core::db::ReportEvent;
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("claude-code", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();
    let transcript = setup.folder("claude").join("transcript.jsonl");

    // a first turn the hooks report in full
    let first = claude_turn("p1", "Check the release notes", "They are complete.");
    std::fs::write(&transcript, &first).unwrap();
    hook_in_transcript(
        &setup.app,
        &session,
        ReportEvent::Prompt {
            prompt: Some("Check the release notes".into()),
        },
        &transcript,
        "p1",
    );
    hook(
        &setup.app,
        &session,
        ReportEvent::TurnEnded {
            end: "done".into(),
            reply: Some("They are complete.".into()),
        },
    );

    // the next prompt's hook times out: the terminal's work is the first
    // sign of the turn, and the transcript holds its prompt
    std::fs::write(
        &transcript,
        first + &claude_turn("p2", "Now tag the release", ""),
    )
    .unwrap();
    common::record(&folder, "state=working:app=claude-code").await;
    let turns = {
        let deadline = std::time::Instant::now() + Duration::from_secs(10);
        loop {
            let turns = db.turns(&session.0, &session.1).unwrap();
            if turns.len() == 2 || std::time::Instant::now() > deadline {
                break turns;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    assert_eq!(turns.len(), 2, "{turns:?}");
    assert_eq!(turns[1].prompt.as_deref(), Some("Now tag the release"));
    assert_eq!(turns[1].agent_turn.as_deref(), Some("p2"));
    assert_eq!(turns[1].ended_at, None);

    // a hook that was only slow reports the same prompt after the terminal:
    // the turn is the one the transcript started
    hook_in_transcript(
        &setup.app,
        &session,
        ReportEvent::Prompt {
            prompt: Some("Now tag the release".into()),
        },
        &transcript,
        "p2",
    );
    let turns = db.turns(&session.0, &session.1).unwrap();
    assert_eq!(turns.len(), 2, "{turns:?}");
    assert_eq!(turns[1].ended_at, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_turn_started_by_a_task_notification_shows_the_agent_working() {
    use pinrail_core::db::ReportEvent;
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("claude-code", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();
    let transcript = setup.folder("claude").join("transcript.jsonl");
    common::record(&folder, "state=idle:app=claude-code").await;
    presence_becomes(&db, &session, |p| p.state == "idle").await;

    // a turn the hooks report in full, which leaves a task running
    let first = claude_turn("p1", "Run the suite in the background", "Started it.");
    std::fs::write(&transcript, &first).unwrap();
    hook_in_transcript(
        &setup.app,
        &session,
        ReportEvent::Prompt {
            prompt: Some("Run the suite in the background".into()),
        },
        &transcript,
        "p1",
    );
    hook(
        &setup.app,
        &session,
        ReportEvent::TurnEnded {
            end: "done".into(),
            reply: Some("Started it.".into()),
        },
    );

    // the task ends and Claude Code starts a turn on its notification,
    // which fires no prompt hook
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let notification = serde_json::json!({"type": "user", "promptId": "p2",
        "origin": {"kind": "task-notification", "producer": "session-task"},
        "isSidechain": false, "timestamp": now,
        "message": {"role": "user", "content": "<task-notification>done</task-notification>"}});
    std::fs::write(&transcript, format!("{first}{notification}\n")).unwrap();
    common::record(&folder, "state=working:app=claude-code").await;
    presence_becomes(&db, &session, |p| p.state == "working").await;

    let turns = db.turns(&session.0, &session.1).unwrap();
    assert_eq!(turns.len(), 2, "{turns:?}");
    assert_eq!(turns[1].agent_turn.as_deref(), Some("p2"));
    assert_eq!(turns[1].prompt, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hosted_run_takes_its_state_from_its_terminal_once_it_reports_there() {
    use pinrail_core::db::ReportEvent;
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("claude-code", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();

    // before its terminal reports, its hooks set the state
    hook(&setup.app, &session, ReportEvent::Working);
    assert_eq!(
        db.presence(&session.0, &session.1).unwrap().unwrap().state,
        "working"
    );

    // the terminal's records set it from then on
    common::record(&folder, "state=idle:app=claude-code").await;
    let idle = presence_becomes(&db, &session, |p| p.state == "idle").await;
    assert_eq!(idle.source, "terminal");
    hook(
        &setup.app,
        &session,
        ReportEvent::Prompt {
            prompt: Some("fix the login".into()),
        },
    );
    // its prompt opens a turn, which works
    let presence = db.presence(&session.0, &session.1).unwrap().unwrap();
    assert_eq!(presence.state, "working");
    assert_eq!(presence.turn, 1);

    common::record(&folder, "state=working:app=claude-code").await;
    presence_becomes(&db, &session, |p| p.state == "working").await;
    // "answer: Red or blue?"
    common::record(
        &folder,
        "state=blocked:kind=question:app=claude-code:msg=YW5zd2VyOiBSZWQgb3IgYmx1ZT8=",
    )
    .await;
    let waiting = presence_becomes(&db, &session, |p| p.state == "needs_input").await;
    assert_eq!(waiting.wait_kind.as_deref(), Some("question"));
    assert_eq!(
        waiting.wait_summary.as_deref(),
        Some("answer: Red or blue?")
    );
    // the hooks' other reports no longer set the state
    hook(&setup.app, &session, ReportEvent::Working);
    assert_eq!(
        db.presence(&session.0, &session.1).unwrap().unwrap().state,
        "needs_input"
    );

    // a subagent's record leaves the session as it is
    common::record(&folder, "state=working:app=claude-code:id=agent-1").await;
    common::record(&folder, "state=done:app=claude-code:id=agent-1").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(
        db.presence(&session.0, &session.1).unwrap().unwrap().state,
        "needs_input"
    );

    // the end of the turn finishes it
    common::record(&folder, "state=working:app=claude-code").await;
    common::record(&folder, "state=done:app=claude-code").await;
    let done = presence_becomes(&db, &session, |p| p.state == "idle").await;
    assert!(done.finished_at.is_some());

    // once the run is stopped, the session's hooks set its state again, as
    // for a session in the person's own terminal
    setup.app.runtime().stop(&run.id, true).await.unwrap();
    presence_becomes(&db, &session, |p| p.state == "stopped").await;
    hook(&setup.app, &session, ReportEvent::Working);
    assert_eq!(
        db.presence(&session.0, &session.1).unwrap().unwrap().state,
        "working"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_hosted_agent_with_a_background_task_is_idle_once_its_turn_ends() {
    use pinrail_core::db::ReportEvent;
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("claude-code", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();
    common::record(&folder, "state=idle:app=claude-code").await;
    presence_becomes(&db, &session, |p| p.state == "idle").await;

    // the person's prompt, which the terminal reports first
    common::record(&folder, "state=working:app=claude-code").await;
    presence_becomes(&db, &session, |p| p.state == "working").await;
    let prompt = ReportEvent::Prompt {
        prompt: Some("run the tests in the background".into()),
    };
    hook(&setup.app, &session, prompt.clone());

    // the turn ends while a shell it started runs on: Claude Code's terminal
    // goes on saying it works, but its prompt takes the next message
    hook(
        &setup.app,
        &session,
        ReportEvent::TurnEnded {
            end: "done".into(),
            reply: Some("Started them.".into()),
        },
    );
    assert_eq!(
        db.presence(&session.0, &session.1).unwrap().unwrap().state,
        "idle"
    );
    common::record(&folder, "state=working:app=claude-code").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        db.presence(&session.0, &session.1).unwrap().unwrap().state,
        "idle"
    );

    // the next prompt works again, whichever reports it first
    hook(&setup.app, &session, prompt);
    assert_eq!(
        db.presence(&session.0, &session.1).unwrap().unwrap().state,
        "working"
    );
    common::record(&folder, "state=done:app=claude-code").await;
    presence_becomes(&db, &session, |p| p.state == "idle").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn grok_waiting_on_its_folder_trust_question_shows_as_needing_the_person() {
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("untrusted");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("grok", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();

    // Grok asks before anything else, and runs no hook until it is
    // answered: only its terminal says so
    common::record(
        &folder,
        "state=blocked:kind=permission:app=grok:msg=VHJ1c3QgdGhpcyBmb2xkZXI/",
    )
    .await;
    let waiting = presence_becomes(&db, &session, |p| p.state == "needs_input").await;
    assert_eq!(waiting.wait_kind.as_deref(), Some("permission"));
    assert_eq!(waiting.wait_summary.as_deref(), Some("Trust this folder?"));

    // answered, it waits for the first prompt
    common::record(&folder, "state=idle:app=grok").await;
    presence_becomes(&db, &session, |p| p.state == "idle").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_transient_auth_wait_on_startup_leaves_no_inbox_notification() {
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("antigravity", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();

    // Antigravity emits "Sign in required" before its cached credentials load,
    // then clears it to idle ~1s later.
    common::record(
        &folder,
        "state=blocked:kind=auth:app=antigravity:msg=U2lnbiBpbiByZXF1aXJlZA==",
    )
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(
        db.presence(&session.0, &session.1)
            .unwrap()
            .is_none_or(|p| p.state != "needs_input"),
        "transient auth wait should be held during the grace window"
    );

    common::record(&folder, "state=idle:app=antigravity").await;
    presence_becomes(&db, &session, |p| p.state == "idle").await;
    assert!(
        db.notification_of(
            0,
            Some(&pinrail_core::db::EventSubject::Session(session.1.clone()))
        )
        .unwrap()
        .is_none(),
        "no inbox notification should be created for a transient auth wait"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_lasting_auth_wait_shows_as_needing_the_person_after_the_grace_window() {
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("antigravity", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();

    common::record(
        &folder,
        "state=blocked:kind=auth:app=antigravity:msg=U2lnbiBpbiByZXF1aXJlZA==",
    )
    .await;
    let waiting = presence_becomes(&db, &session, |p| p.state == "needs_input").await;
    assert_eq!(waiting.wait_kind.as_deref(), Some("auth"));
    assert_eq!(waiting.wait_summary.as_deref(), Some("Sign in required"));

    let notice = db
        .notification_of(
            0,
            Some(&pinrail_core::db::EventSubject::Session(session.1.clone())),
        )
        .unwrap()
        .expect("a lasting auth wait should create an inbox notification");
    assert_eq!(notice.reason, "input_requested");
    assert!(notice.waiting);
}

fn hook_with_transcript(
    app: &Pinrail,
    (agent, session): &(String, String),
    event: pinrail_core::db::ReportEvent,
    transcript: &std::path::Path,
) {
    let now = chrono::Utc::now();
    let report = pinrail_core::db::Report {
        event,
        at: now,
        process: None,
        origin: Default::default(),
        transcript_path: Some(transcript.to_string_lossy().into_owned()),
        agent_turn: None,
        cut: false,
        source: pinrail_core::db::Source::Hook,
    };
    app.reviews()
        .report(agent, session, &report, true, now)
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn antigravity_approve_plan_after_non_blocking_artifact_leaves_session_idle() {
    use pinrail_core::db::ReportEvent;
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("antigravity", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();

    let transcript = folder.join("transcript.jsonl");
    std::fs::write(
        &transcript,
        concat!(
            r#"{"step_index":1,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"Write the video script"}"#,
            "\n",
            r#"{"step_index":2,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"write_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":false,\"Summary\":\"Video script\",\"UserFacing\":true}","Path":"\"/brain/script.md\""}}]}"#,
            "\n",
            r#"{"step_index":3,"source":"MODEL","type":"GENERIC","status":"DONE","content":"Created file."}"#,
            "\n",
            r#"{"step_index":4,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"Done writing the script."}"#,
            "\n",
        ),
    )
    .unwrap();

    common::record(&folder, "state=idle:app=antigravity").await;
    presence_becomes(&db, &session, |p| p.state == "idle").await;

    hook_with_transcript(
        &setup.app,
        &session,
        ReportEvent::Prompt {
            prompt: Some("Write the video script".into()),
        },
        &transcript,
    );
    common::record(&folder, "state=working:app=antigravity").await;
    presence_becomes(&db, &session, |p| p.state == "working").await;

    hook_with_transcript(
        &setup.app,
        &session,
        ReportEvent::TurnEnded {
            end: "done".into(),
            reply: Some("Done writing the script.".into()),
        },
        &transcript,
    );
    let ended = presence_becomes(&db, &session, |p| p.state == "idle").await;
    setup
        .app
        .reviews()
        .set_seen(&session.0, &session.1, true)
        .unwrap();

    // Antigravity emits OSC 7501 blocked:permission:"Approve plan" when idle
    // with an unreviewed userFacing artifact even though RequestFeedback was false.
    common::record(
        &folder,
        "state=blocked:kind=permission:app=antigravity:msg=QXBwcm92ZSBwbGFu",
    )
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;

    let presence = db.presence(&session.0, &session.1).unwrap().unwrap();
    assert_eq!(presence.state, "idle");
    assert_eq!(presence.wait_kind, None);
    assert_eq!(presence.wait_summary, None);
    assert_eq!(presence.finished_at, ended.finished_at);
    let notice = db
        .notification_of(
            0,
            Some(&pinrail_core::db::EventSubject::Session(session.1.clone())),
        )
        .unwrap();
    assert!(
        notice
            .as_ref()
            .is_none_or(|n| n.reason != "input_requested" && !n.waiting),
        "no waiting input_requested notification should be created: {notice:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn antigravity_approve_plan_before_stop_hook_ends_non_blocking_turn_cleanly() {
    use pinrail_core::db::ReportEvent;
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("antigravity", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();

    let transcript = folder.join("transcript.jsonl");
    std::fs::write(
        &transcript,
        concat!(
            r#"{"step_index":1,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"Write script"}"#,
            "\n",
            r#"{"step_index":2,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"write_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":false,\"Summary\":\"Script\",\"UserFacing\":true}","Path":"\"/brain/script.md\""}}]}"#,
            "\n",
            r#"{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"Finished."}"#,
            "\n",
        ),
    )
    .unwrap();

    common::record(&folder, "state=idle:app=antigravity").await;
    presence_becomes(&db, &session, |p| p.state == "idle").await;

    hook_with_transcript(
        &setup.app,
        &session,
        ReportEvent::Prompt {
            prompt: Some("Write script".into()),
        },
        &transcript,
    );
    common::record(&folder, "state=working:app=antigravity").await;
    presence_becomes(&db, &session, |p| p.state == "working").await;

    // OSC 7501 arrives before Stop hook (or Stop hook was dropped): session
    // finishes cleanly as idle instead of blocking on "Approve plan".
    common::record(
        &folder,
        "state=blocked:kind=permission:app=antigravity:msg=QXBwcm92ZSBwbGFu",
    )
    .await;
    let idle = presence_becomes(&db, &session, |p| p.state == "idle").await;
    assert_eq!(idle.wait_kind, None);
    assert!(idle.finished_at.is_some());

    // When the Stop hook arrives with the reply, it still attaches to the turn.
    hook_with_transcript(
        &setup.app,
        &session,
        ReportEvent::TurnEnded {
            end: "done".into(),
            reply: Some("Finished.".into()),
        },
        &transcript,
    );
    let turns = db.turns(&session.0, &session.1).unwrap();
    assert_eq!(turns.last().and_then(|t| t.reply()), Some("Finished."));
}

#[tokio::test(flavor = "multi_thread")]
async fn antigravity_approve_plan_for_request_feedback_artifact_shows_as_needing_input() {
    use pinrail_core::db::ReportEvent;
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("antigravity", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();

    let transcript = folder.join("transcript.jsonl");
    std::fs::write(
        &transcript,
        concat!(
            r#"{"step_index":1,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"Make a plan"}"#,
            "\n",
            r#"{"step_index":2,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"write_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":true,\"Summary\":\"Implementation plan\",\"UserFacing\":true}","Path":"\"/brain/implementation_plan.md\""}}]}"#,
            "\n",
            r#"{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"Please approve the plan."}"#,
            "\n",
        ),
    )
    .unwrap();

    common::record(&folder, "state=idle:app=antigravity").await;
    presence_becomes(&db, &session, |p| p.state == "idle").await;

    hook_with_transcript(
        &setup.app,
        &session,
        ReportEvent::Prompt {
            prompt: Some("Make a plan".into()),
        },
        &transcript,
    );
    common::record(&folder, "state=working:app=antigravity").await;
    presence_becomes(&db, &session, |p| p.state == "working").await;

    common::record(
        &folder,
        "state=blocked:kind=permission:app=antigravity:msg=QXBwcm92ZSBwbGFu",
    )
    .await;
    let waiting = presence_becomes(&db, &session, |p| p.state == "needs_input").await;
    assert_eq!(waiting.wait_kind.as_deref(), Some("permission"));
    assert_eq!(waiting.wait_summary.as_deref(), Some("Approve plan"));
}

#[tokio::test(flavor = "multi_thread")]
async fn antigravity_stale_request_feedback_from_earlier_turn_does_not_block_later_turn() {
    use pinrail_core::db::ReportEvent;
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("antigravity", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();

    let transcript = folder.join("transcript.jsonl");
    std::fs::write(
        &transcript,
        concat!(
            r#"{"step_index":1,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"Make a plan"}"#,
            "\n",
            r#"{"step_index":2,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"write_file","args":{"ArtifactMetadata":"{\"RequestFeedback\":true,\"Summary\":\"Plan\",\"UserFacing\":true}","Path":"\"/brain/implementation_plan.md\""}}]}"#,
            "\n",
            r#"{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"Please approve."}"#,
            "\n",
            r#"{"step_index":4,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"Approved, implement it"}"#,
            "\n",
            r#"{"step_index":5,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"Implemented."}"#,
            "\n",
        ),
    )
    .unwrap();

    common::record(&folder, "state=idle:app=antigravity").await;
    presence_becomes(&db, &session, |p| p.state == "idle").await;

    hook_with_transcript(
        &setup.app,
        &session,
        ReportEvent::Prompt {
            prompt: Some("Approved, implement it".into()),
        },
        &transcript,
    );
    common::record(&folder, "state=working:app=antigravity").await;
    presence_becomes(&db, &session, |p| p.state == "working").await;

    hook_with_transcript(
        &setup.app,
        &session,
        ReportEvent::TurnEnded {
            end: "done".into(),
            reply: Some("Implemented.".into()),
        },
        &transcript,
    );
    presence_becomes(&db, &session, |p| p.state == "idle").await;

    common::record(
        &folder,
        "state=blocked:kind=permission:app=antigravity:msg=QXBwcm92ZSBwbGFu",
    )
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;

    let presence = db.presence(&session.0, &session.1).unwrap().unwrap();
    assert_eq!(presence.state, "idle");
    assert_eq!(presence.wait_kind, None);
    assert_eq!(presence.wait_summary, None);
}

#[tokio::test(flavor = "multi_thread")]
async fn cursor_asking_a_permission_in_its_notification_shows_as_waiting() {
    let setup = Setup::new();
    setup.turn_on().await;
    let folder = setup.folder("app");
    std::fs::write(folder.join("records"), "").unwrap();
    let run = setup
        .app
        .runtime()
        .start(&start("cursor", &folder))
        .await
        .unwrap();
    file(folder.join("token")).await;
    let session = run.session.clone().unwrap();
    let db = setup.db();

    // Cursor has no hook for it, and says it in a notification while its
    // terminal is not focused
    common::notify(&folder, "Cursor;Approve command: rm -rf build").await;
    let waiting = presence_becomes(&db, &session, |p| p.state == "needs_input").await;
    assert_eq!(waiting.wait_kind.as_deref(), Some("permission"));
    assert_eq!(waiting.wait_summary.as_deref(), Some("rm -rf build"));
    // its hooks still set the state: the command it runs is work
    hook(&setup.app, &session, pinrail_core::db::ReportEvent::Working);
    assert_eq!(
        db.presence(&session.0, &session.1).unwrap().unwrap().state,
        "working"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn cursor_runs_in_a_terminal_it_knows_how_to_notify_in() {
    // Cursor sends its notifications only to terminals it recognises; Pinrail's
    // is built on Ghostty's terminal library
    let setup = Setup::new();
    setup.turn_on().await;
    for (agent, expected) in [("cursor", "ghostty"), ("claude-code", "Pinrail")] {
        let folder = setup.folder(agent);
        setup
            .app
            .runtime()
            .start(&start(agent, &folder))
            .await
            .unwrap();
        file(folder.join("token")).await;
        assert_eq!(
            std::fs::read_to_string(folder.join("term_program")).unwrap(),
            expected,
            "{agent}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_reaches_the_ssh_agent_of_the_desktop_session() {
    let setup = Setup::with(|config| {
        config.session_env = [("SSH_AUTH_SOCK".into(), "/session/agent".into())].into();
    });
    setup.turn_on().await;
    let folder = setup.folder("app");
    setup
        .app
        .runtime()
        .start(&start("claude-code", &folder))
        .await
        .unwrap();
    assert_eq!(file(folder.join("ssh_agent")).await, "/session/agent");
}

/// Runs git in `folder`, which must succeed.
fn git(folder: &Path, args: &[&str]) {
    let out = std::process::Command::new("git")
        .arg("-C")
        .arg(folder)
        .args(args)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_s_session_takes_the_repository_and_branch_of_its_folder() {
    let setup = Setup::new();
    setup.turn_on().await;
    let db = setup.db();

    let checkout = setup.folder("api");
    git(&checkout, &["init", "-q", "-b", "fix/login"]);
    git(
        &checkout,
        &["remote", "add", "origin", "git@github.com:acme/api.git"],
    );
    let run = setup
        .app
        .runtime()
        .start(&start("claude-code", &checkout))
        .await
        .unwrap();
    let (agent, id) = run.session.clone().unwrap();
    // no hook has reported, and the session already knows where it works
    let session = db
        .session(&agent, &id, chrono::Utc::now())
        .unwrap()
        .unwrap();
    assert_eq!(session.repo.as_deref(), Some("acme/api"));
    assert_eq!(session.reference.as_deref(), Some("fix/login"));

    // a folder outside a checkout starts all the same, with no repository
    let plain = setup.folder("plain");
    let run = setup
        .app
        .runtime()
        .start(&start("claude-code", &plain))
        .await
        .unwrap();
    let (agent, id) = run.session.clone().unwrap();
    let session = db
        .session(&agent, &id, chrono::Utc::now())
        .unwrap()
        .unwrap();
    assert_eq!(session.repo, None);
    assert_eq!(session.folder.as_deref(), plain.to_str());
}

/// Sends a hook report through the HTTP API with a run token.
async fn post_report(
    app: &Arc<Pinrail>,
    agent: &str,
    agent_session: &str,
    token: &str,
    process: &(i64, String),
    mut body: Value,
) -> (axum::http::StatusCode, Value) {
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    body["process"] = json!({"pid": process.0, "started": process.1});
    let request = Request::builder()
        .method("POST")
        .uri(format!("/api/v1/sessions/{agent}/{agent_session}/reports"))
        .header("host", "127.0.0.1:4747")
        .header("content-type", "application/json")
        .header("authorization", format!("Run {token}"))
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = pinrail_core::api::router(app.clone())
        .oneshot(request)
        .await
        .unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let value = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes)
            .unwrap_or(Value::String(String::from_utf8_lossy(&bytes).into()))
    };
    (status, value)
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unbound_run_binds_to_an_existing_session_on_its_first_non_start_hook() {
    let setup = Setup::new();
    setup.turn_on().await;
    let db = setup.db();
    let now = chrono::Utc::now();

    // an existing conversation that Pinrail already recorded
    let existing_agent_session = "6fa3f07b-f988-478f-aaa2-e80bf573fc08";
    let (existing_id, _) = db
        .resolve_session("antigravity", existing_agent_session, now)
        .unwrap();

    // a new antigravity run starts with a placeholder session and no agent_session
    let folder = setup.folder("app");
    let run = setup
        .app
        .runtime()
        .start(&start("antigravity", &folder))
        .await
        .unwrap();
    let (_, placeholder_id) = run.session.clone().unwrap();
    assert_eq!(run.agent_session, None);

    let token = file(folder.join("token")).await;
    let process = db.run(&run.id).unwrap().unwrap().process.unwrap();

    // the first hook is Working (not a SessionStart) for the existing conversation
    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        existing_agent_session,
        &token,
        &process,
        json!({"event": "working"}),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    // the run moved from the placeholder to the existing session
    let updated = db.run(&run.id).unwrap().unwrap();
    assert_eq!(
        updated.session,
        Some(("antigravity".into(), existing_id.clone()))
    );
    assert_eq!(
        updated.agent_session.as_deref(),
        Some(existing_agent_session)
    );
    let placeholder = db
        .presence("antigravity", &placeholder_id)
        .unwrap()
        .unwrap();
    assert_eq!(
        (
            placeholder.state.as_str(),
            placeholder.stop_reason.as_deref()
        ),
        ("stopped", Some("cleared"))
    );

    // subsequent prompt and reply are recorded on the existing session
    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        existing_agent_session,
        &token,
        &process,
        json!({
            "event": "prompt",
            "detail": {"prompt": "continue from where we left off"},
        }),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        existing_agent_session,
        &token,
        &process,
        json!({
            "event": "turn_ended",
            "end": "done",
            "detail": {"reply": "Picked right back up."},
        }),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    let turns = db.turns("antigravity", &existing_id).unwrap();
    assert_eq!(turns.len(), 1);
    assert_eq!(
        turns[0].prompt.as_deref(),
        Some("continue from where we left off")
    );
    assert_eq!(turns[0].replies.len(), 1);
    assert_eq!(turns[0].replies[0].text, "Picked right back up.");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_antigravity_run_moves_to_a_resumed_conversation_on_a_prompt_hook() {
    let setup = Setup::new();
    setup.turn_on().await;
    let db = setup.db();
    let now = chrono::Utc::now();

    // an earlier conversation already exists in Pinrail
    let resumed_agent_session = "resumed-conv-2";
    let (resumed_id, _) = db
        .resolve_session("antigravity", resumed_agent_session, now)
        .unwrap();

    // start an antigravity run and bind it to its initial conversation
    let folder = setup.folder("app");
    let run = setup
        .app
        .runtime()
        .start(&start("antigravity", &folder))
        .await
        .unwrap();
    let (_, first_id) = run.session.clone().unwrap();
    let token = file(folder.join("token")).await;
    let process = db.run(&run.id).unwrap().unwrap().process.unwrap();

    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        "initial-conv-1",
        &token,
        &process,
        json!({"event": "started", "source": "startup"}),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");
    assert_eq!(
        db.run(&run.id).unwrap().unwrap().agent_session.as_deref(),
        Some("initial-conv-1")
    );

    // switching to the resumed conversation mid-run sends Prompt without SessionStart
    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        resumed_agent_session,
        &token,
        &process,
        json!({
            "event": "prompt",
            "detail": {"prompt": "check the resumed thread"},
        }),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        resumed_agent_session,
        &token,
        &process,
        json!({
            "event": "turn_ended",
            "end": "done",
            "detail": {"reply": "Checked and verified."},
        }),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    // the run moved to the resumed conversation, cleared the first, and recorded the turn
    let updated = db.run(&run.id).unwrap().unwrap();
    assert_eq!(
        updated.session,
        Some(("antigravity".into(), resumed_id.clone()))
    );
    assert_eq!(
        updated.agent_session.as_deref(),
        Some(resumed_agent_session)
    );
    let first = db.presence("antigravity", &first_id).unwrap().unwrap();
    assert_eq!(
        (first.state.as_str(), first.stop_reason.as_deref()),
        ("stopped", Some("cleared"))
    );

    let turns = db.turns("antigravity", &resumed_id).unwrap();
    assert_eq!(turns.len(), 1);
    assert_eq!(turns[0].prompt.as_deref(), Some("check the resumed thread"));
    assert_eq!(turns[0].replies.len(), 1);
    assert_eq!(turns[0].replies[0].text, "Checked and verified.");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_moves_to_a_session_from_a_nested_clone_leaves_its_repository() {
    let setup = Setup::new();
    setup.turn_on().await;
    let db = setup.db();
    let resumed = "resumed-conv-3";
    let origin = json!({"repo": "acme", "ref": "main"});
    setup
        .app
        .reviews()
        .status(
            "antigravity",
            resumed,
            "Working",
            pinrail_core::db::StatusKind::Start,
            Some(&origin),
            None,
        )
        .unwrap();

    let folder = setup.folder("app");
    let run = setup
        .app
        .runtime()
        .start(&start("antigravity", &folder))
        .await
        .unwrap();
    let token = file(folder.join("token")).await;
    let process = db.run(&run.id).unwrap().unwrap().process.unwrap();
    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        resumed,
        &token,
        &process,
        json!({
            "event": "prompt",
            "detail": {"prompt": "go on"},
            "origin": {"repo": "other/lib", "ref": "v2", "inside": "acme"},
        }),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    let (agent, id) = db.run(&run.id).unwrap().unwrap().session.unwrap();
    let session = db
        .session(&agent, &id, chrono::Utc::now())
        .unwrap()
        .unwrap();
    assert_eq!(session.agent_session.as_deref(), Some(resumed));
    assert_eq!(session.repo.as_deref(), Some("acme"));
    assert_eq!(session.reference.as_deref(), Some("main"));
    let (_, repos) = db.repos_after(0).unwrap();
    assert!(
        repos.iter().all(|(name, _)| name != "other/lib"),
        "{repos:?}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn antigravity_preserves_multiple_replies_in_one_turn_without_duplicating_wakeups() {
    let setup = Setup::new();
    setup.turn_on().await;
    let db = setup.db();
    let folder = setup.folder("app");
    let run = setup
        .app
        .runtime()
        .start(&start("antigravity", &folder))
        .await
        .unwrap();
    let token = file(folder.join("token")).await;
    let process = db.run(&run.id).unwrap().unwrap().process.unwrap();
    let conv = "agy-multi-reply-1286";
    let transcript = setup.dir.path().join("transcript_full.jsonl");
    let adapter = pinrail_runtime::adapter("antigravity").unwrap();
    let parse_body = |event: &str, input: serde_json::Value| {
        adapter
            .parse_hook(event, &input, &|k| {
                (k == "ANTIGRAVITY_CONVERSATION_ID").then(|| conv.to_string())
            })
            .unwrap()
            .to_body()
    };

    // Turn 1: agent writes a long guide, a background task finishes mid-turn
    // (SYSTEM_MESSAGE) before Stop fires, and the agent adds a short postscript.
    std::fs::write(
        &transcript,
        concat!(
            r#"{"step_index":0,"type":"USER_INPUT","status":"DONE","content":"<USER_REQUEST>\nGive me instructions\n</USER_REQUEST>"}"#,
            "\n",
        ),
    )
    .unwrap();
    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        conv,
        &token,
        &process,
        parse_body(
            "invocation",
            json!({
                "conversationId": conv,
                "cwd": folder.to_string_lossy(),
                "invocationNum": 0,
                "initialNumSteps": 1,
                "lastUserInput": "Give me instructions",
                "transcriptPath": transcript.to_string_lossy(),
            }),
        ),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    std::fs::write(
        &transcript,
        concat!(
            r#"{"step_index":0,"type":"USER_INPUT","status":"DONE","content":"<USER_REQUEST>\nGive me instructions\n</USER_REQUEST>"}"#,
            "\n",
            r#"{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","content":"Here is the complete guide."}"#,
            "\n",
            r#"{"step_index":2,"type":"SYSTEM_MESSAGE","status":"DONE","content":"Background task finished."}"#,
            "\n",
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","content":"Quick follow-up note."}"#,
            "\n",
        ),
    )
    .unwrap();
    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        conv,
        &token,
        &process,
        parse_body(
            "stop",
            json!({
                "conversationId": conv,
                "cwd": folder.to_string_lossy(),
                "lastUserInput": "Give me instructions",
                "terminationReason": "NO_TOOL_CALL",
                "transcriptPath": transcript.to_string_lossy(),
            }),
        ),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    // Turn 2: a later background task wakes agy AFTER Stop #1 fired, opening a
    // new turn at initialNumSteps = 5; Stop #2 must not repeat Turn 1's replies.
    std::fs::write(
        &transcript,
        concat!(
            r#"{"step_index":0,"type":"USER_INPUT","status":"DONE","content":"<USER_REQUEST>\nGive me instructions\n</USER_REQUEST>"}"#,
            "\n",
            r#"{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","content":"Here is the complete guide."}"#,
            "\n",
            r#"{"step_index":2,"type":"SYSTEM_MESSAGE","status":"DONE","content":"Background task finished."}"#,
            "\n",
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","content":"Quick follow-up note."}"#,
            "\n",
            r#"{"step_index":4,"type":"SYSTEM_MESSAGE","status":"DONE","content":"Review approved."}"#,
            "\n",
        ),
    )
    .unwrap();
    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        conv,
        &token,
        &process,
        parse_body(
            "invocation",
            json!({
                "conversationId": conv,
                "cwd": folder.to_string_lossy(),
                "invocationNum": 0,
                "initialNumSteps": 5,
                "lastUserInput": "Give me instructions",
                "transcriptPath": transcript.to_string_lossy(),
            }),
        ),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    std::fs::write(
        &transcript,
        concat!(
            r#"{"step_index":0,"type":"USER_INPUT","status":"DONE","content":"<USER_REQUEST>\nGive me instructions\n</USER_REQUEST>"}"#,
            "\n",
            r#"{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","content":"Here is the complete guide."}"#,
            "\n",
            r#"{"step_index":2,"type":"SYSTEM_MESSAGE","status":"DONE","content":"Background task finished."}"#,
            "\n",
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","content":"Quick follow-up note."}"#,
            "\n",
            r#"{"step_index":4,"type":"SYSTEM_MESSAGE","status":"DONE","content":"Review approved."}"#,
            "\n",
            r#"{"step_index":5,"type":"PLANNER_RESPONSE","status":"DONE","content":"Marked done."}"#,
            "\n",
        ),
    )
    .unwrap();
    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        conv,
        &token,
        &process,
        parse_body(
            "stop",
            json!({
                "conversationId": conv,
                "cwd": folder.to_string_lossy(),
                "lastUserInput": "Give me instructions",
                "terminationReason": "NO_TOOL_CALL",
                "transcriptPath": transcript.to_string_lossy(),
            }),
        ),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    // Turn 3: a new prompt whose turn produces no reply text must not leak Turn 2's reply.
    std::fs::write(
        &transcript,
        concat!(
            r#"{"step_index":0,"type":"USER_INPUT","status":"DONE","content":"<USER_REQUEST>\nGive me instructions\n</USER_REQUEST>"}"#,
            "\n",
            r#"{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","content":"Here is the complete guide."}"#,
            "\n",
            r#"{"step_index":2,"type":"SYSTEM_MESSAGE","status":"DONE","content":"Background task finished."}"#,
            "\n",
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","content":"Quick follow-up note."}"#,
            "\n",
            r#"{"step_index":4,"type":"SYSTEM_MESSAGE","status":"DONE","content":"Review approved."}"#,
            "\n",
            r#"{"step_index":5,"type":"PLANNER_RESPONSE","status":"DONE","content":"Marked done."}"#,
            "\n",
            r#"{"step_index":6,"type":"USER_INPUT","status":"DONE","content":"<USER_REQUEST>\nSilent turn\n</USER_REQUEST>"}"#,
            "\n",
        ),
    )
    .unwrap();
    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        conv,
        &token,
        &process,
        parse_body(
            "invocation",
            json!({
                "conversationId": conv,
                "cwd": folder.to_string_lossy(),
                "invocationNum": 0,
                "initialNumSteps": 7,
                "lastUserInput": "Silent turn",
                "transcriptPath": transcript.to_string_lossy(),
            }),
        ),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    let (status, body) = post_report(
        &setup.app,
        "antigravity",
        conv,
        &token,
        &process,
        parse_body(
            "stop",
            json!({
                "conversationId": conv,
                "cwd": folder.to_string_lossy(),
                "lastUserInput": "Silent turn",
                "terminationReason": "NO_TOOL_CALL",
                "transcriptPath": transcript.to_string_lossy(),
            }),
        ),
    )
    .await;
    assert_eq!(status, axum::http::StatusCode::NO_CONTENT, "{body}");

    let (_, session_id) = db.run(&run.id).unwrap().unwrap().session.unwrap();
    let turns = db.turns("antigravity", &session_id).unwrap();
    assert_eq!(turns.len(), 3);
    assert_eq!(turns[0].prompt.as_deref(), Some("Give me instructions"));
    assert_eq!(turns[0].replies.len(), 1);
    assert_eq!(
        turns[0].replies[0].text,
        "Here is the complete guide.\n\nQuick follow-up note."
    );
    assert_eq!(turns[1].prompt, None);
    assert_eq!(turns[1].replies.len(), 1);
    assert_eq!(turns[1].replies[0].text, "Marked done.");
    assert_eq!(turns[2].prompt.as_deref(), Some("Silent turn"));
    assert!(turns[2].replies.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn on_this_computer_the_terminals_another_computer_started_are_kept() {
    let setup = Setup::new();
    let runtime = setup.app.runtime();
    let owner = runtime.owner().to_string();
    let listed = json!([
        // started by this core, whose run it no longer has
        {"terminal": "t_mine", "labels": {"run": "run_mine", "core": owner}},
        // started by a computer that reaches this one as a server
        {"terminal": "t_theirs", "labels": {"run": "run_theirs", "core": "c0ffee"}},
        // started before terminals named their core
        {"terminal": "t_old", "labels": {"run": "run_old"}},
    ]);
    let listing = runtime.before_listing();
    let reconciled = runtime.reconcile("local", None, &listed, listing).unwrap();
    assert_eq!(reconciled.orphans, ["t_mine", "t_old"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn on_a_server_only_the_terminals_of_its_own_runs_are_stopped() {
    let setup = Setup::new();
    let db = setup.db();
    let folder = setup.folder("app");
    let runtime = setup.app.runtime();
    let server = runtime.hosts().add_ssh_host("box", "p@box").unwrap();
    let alias = runtime.hosts().add_ssh_host("alias", "p@alias").unwrap();
    let now = chrono::Utc::now();
    let folder = folder.to_string_lossy().into_owned();
    for (id, host) in [("run_mine", &server.id), ("run_alias", &alias.id)] {
        db.insert_run(
            &NewRun {
                id,
                host,
                agent: "claude-code",
                kind: "start",
                folder: &folder,
                argv: &[],
                task: None,
                args: &[],
                created_by: "app",
                token_digest: id,
                session: None,
                agent_session: None,
                checkout: None,
                parent: None,
            },
            now,
        )
        .unwrap();
        db.end_run(id, "exited", Some(0), None, now).unwrap();
    }
    let terminal = |id: &str, run: &str| json!({"terminal": id, "labels": {"run": run}});
    let listed = json!([
        // a run of this host that ended
        terminal("t_mine", "run_mine"),
        // the same server added under another name
        terminal("t_alias", "run_alias"),
        // another computer paired with the server
        terminal("t_theirs", "run_of_another_computer"),
    ]);
    let listing = runtime.before_listing();
    let reconciled = runtime
        .reconcile(&server.id, None, &listed, listing)
        .unwrap();
    assert_eq!(reconciled.orphans, ["t_mine"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_s_agent_trusts_its_folder_without_asking() {
    let setup = Setup::new();
    setup.turn_on().await;
    for (agent, trusts) in [("grok", "--trust\n"), ("agy", "--add-dir\n")] {
        let chat = Start {
            folder: String::new(),
            chat: true,
            ..start(agent, Path::new(""))
        };
        let run = setup.app.runtime().start(&chat).await.unwrap();
        let argv = file(Path::new(&run.folder).join("argv")).await;
        assert!(argv.contains(trusts), "{argv}");
        // and starting it again adds it for the new folder only
        let (_, args) = setup.app.runtime().run_launch(&run.id).unwrap().unwrap();
        assert_eq!(args, [""; 0]);
        // only a folder Pinrail made is trusted so
        let folder = setup.folder(agent);
        let start = start(agent, &folder);
        setup.app.runtime().start(&start).await.unwrap();
        let argv = file(folder.join("argv")).await;
        assert!(!argv.contains(trusts), "{argv}");
    }
}
