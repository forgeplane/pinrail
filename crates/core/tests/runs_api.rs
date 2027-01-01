//! The runs routes: the person starts an agent in a folder, lists and
//! reads its runs, and stops one. A report sent with a run token speaks
//! for the run's session only from the run's own agent process.

use crate::common;

use std::time::{Duration, Instant};

use axum::http::StatusCode;
use pinrail_core::runtime;
use serde_json::{Value, json};

use common::{App, call, call_as};

/// A core linked to a host, whose runs find the stand-in `claude`.
async fn linked() -> App {
    linked_as(&["claude"]).await
}

/// A core linked to a host, whose runs find the stand-in agent as each of
/// `names`.
async fn linked_as(names: &[&str]) -> App {
    let hosts = tempfile::tempdir().unwrap();
    let registration = common::host(hosts.path());
    let path = common::stand_in_path_as(hosts.path(), names);
    let app = common::app_with(|config| {
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
        config.run_env.insert("PATH".into(), path);
    });
    // the host's folder lives as long as the test
    std::mem::forget(hosts);
    runtime::watch(app.state.clone());
    let deadline = Instant::now() + Duration::from_secs(10);
    while app.state.runtime().status()["state"] != "ready" {
        assert!(Instant::now() < deadline, "the host did not connect");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    app
}

fn folder(app: &App, name: &str) -> String {
    let folder = app.dir.path().join(name);
    std::fs::create_dir_all(&folder).unwrap();
    folder.to_string_lossy().into_owned()
}

/// The run once `done` holds for it.
async fn run_becomes(app: &App, id: &str, done: impl Fn(&Value) -> bool) -> Value {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let (_, run) = call(app, "GET", &format!("/api/v1/runs/{id}"), None).await;
        if done(&run) {
            return run;
        }
        assert!(Instant::now() < deadline, "{run}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

async fn token(folder: &str) -> String {
    let path = std::path::Path::new(folder).join("token");
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Ok(token) = std::fs::read_to_string(&path)
            && !token.is_empty()
        {
            return token;
        }
        assert!(Instant::now() < deadline, "the agent wrote no token");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_person_starts_lists_and_stops_a_run() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let body = json!({"host": "local", "agent": "claude-code", "folder": folder,
                      "task": "fix the login", "local_id": "l-1"});

    // only the person starts an agent
    let (status, _) = call_as(&app, "POST", "/api/v1/runs", Some(body.clone()), &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body.clone())).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let run = &started["run"];
    let id = run["id"].as_str().unwrap().to_string();
    assert_eq!(run["state"], "running");
    assert!(run["terminal"].as_str().unwrap().starts_with("local:t_"));
    assert_eq!(started["session"]["agent"], "claude-code");
    let session = started["session"]["id"].as_str().unwrap().to_string();

    // the same local_id is the same run
    let (status, again) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED);
    assert_eq!(again["run"]["id"], id.as_str());

    let (_, live) = call(&app, "GET", "/api/v1/runs?state=live", None).await;
    assert_eq!(live["runs"].as_array().unwrap().len(), 1);
    let (_, of_session) = call(
        &app,
        "GET",
        &format!("/api/v1/runs?session=claude-code/{session}"),
        None,
    )
    .await;
    assert_eq!(of_session["runs"][0]["id"], id.as_str());
    // Pinrail's id alone names the session too
    let (_, by_id) = call(
        &app,
        "GET",
        &format!("/api/v1/runs?session={session}"),
        None,
    )
    .await;
    assert_eq!(by_id["runs"][0]["id"], id.as_str());
    let (_, none) = call(&app, "GET", "/api/v1/runs?session=ses_none", None).await;
    assert_eq!(none["runs"].as_array().unwrap().len(), 0);
    let (_, shown) = call(&app, "GET", &format!("/api/v1/runs/{id}"), None).await;
    assert_eq!(shown["sessions"][0]["id"], session.as_str());

    token(&folder).await;
    let (status, _) = call(&app, "POST", &format!("/api/v1/runs/{id}/stop"), None).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let run = run_becomes(&app, &id, |r| r["state"] == "ended").await;
    assert_eq!(run["end_reason"], "stopped");
    let (_, ended) = call(&app, "GET", "/api/v1/runs?state=ended", None).await;
    assert_eq!(ended["runs"][0]["id"], id.as_str());

    let (status, _) = call(&app, "GET", "/api/v1/runs/run_none", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_cli_starts_runs_as_its_own_and_reads_the_host() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let bearer = format!("Bearer {}", app.state.config().person_token);
    let cli = [
        ("authorization", bearer.as_str()),
        ("x-pinrail-client", "cli"),
    ];
    let (status, started) = call_as(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
        &cli,
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    assert_eq!(started["run"]["created_by"], "cli");

    let (status, host) = call_as(&app, "GET", "/api/v1/hosts/local", None, &cli).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(host["link"]["state"], "ready");
    assert_eq!(host["info"]["terminals"], 1);
    let terminal = started["run"]["terminal"].as_str().unwrap();
    assert_eq!(
        format!(
            "local:{}",
            host["terminals"][0]["terminal"].as_str().unwrap()
        ),
        terminal
    );
    // only the person reads it
    let (status, _) = call_as(&app, "GET", "/api/v1/hosts/local", None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = call_as(&app, "GET", "/api/v1/hosts/other", None, &cli).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_that_cannot_happen_answers_with_its_reason() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let missing = app
        .dir
        .path()
        .join("missing")
        .to_string_lossy()
        .into_owned();
    for (body, status, kind) in [
        (
            json!({"agent": "gemini", "folder": folder}),
            StatusCode::BAD_REQUEST,
            "invalid",
        ),
        (
            json!({"agent": "claude-code", "folder": folder, "args": ["--dangerously-skip-permissions"]}),
            StatusCode::BAD_REQUEST,
            "invalid",
        ),
        // Codex is not on the runs' PATH
        (
            json!({"agent": "codex", "folder": folder}),
            StatusCode::NOT_FOUND,
            "agent_not_found",
        ),
        (
            json!({"agent": "claude-code", "folder": missing}),
            StatusCode::UNPROCESSABLE_ENTITY,
            "folder_missing",
        ),
    ] {
        let (got, answer) = call(&app, "POST", "/api/v1/runs", Some(body.clone())).await;
        assert_eq!(
            (got, answer["error"].as_str()),
            (status, Some(kind)),
            "{body}"
        );
    }

    // a flag that turns permission checks off is refused in the spec's words
    let (_, answer) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder,
                    "args": ["--model", "opus", "--dangerously-skip-permissions"]})),
    )
    .await;
    assert_eq!(
        answer["violations"][0]["message"],
        "Pinrail does not start agents with permission checks turned off \
         (--dangerously-skip-permissions).",
        "{answer}"
    );
}

/// A report of `event` for the session, from `process`, with the run's
/// token.
async fn report(
    app: &App,
    session: &str,
    body: Value,
    process: &(i64, String),
    token: &str,
) -> (StatusCode, Value) {
    let mut body = body;
    body["process"] = json!({"pid": process.0, "started": process.1});
    call_as(
        app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{session}/reports"),
        Some(body),
        &[("authorization", &format!("Run {token}"))],
    )
    .await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_token_speaks_for_the_runs_session_only_from_its_own_process() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let (_, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
    )
    .await;
    let id = started["run"]["id"].as_str().unwrap().to_string();
    let first = started["session"]["id"].as_str().unwrap().to_string();
    // the agent names its session by its own id
    let agent_session = started["session"]["agent_session"].as_str().unwrap();
    let token = token(&folder).await;
    let own = common::db(&app).run(&id).unwrap().unwrap().process.unwrap();

    let (status, _) = report(
        &app,
        agent_session,
        json!({"event": "working"}),
        &own,
        &token,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    // another session's report from the run's process is refused
    let (status, answer) = report(&app, "s-other", json!({"event": "working"}), &own, &token).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(answer["error"], "run_mismatch");

    // /clear moves the run to a new session, and stops the one it left
    let (status, _) = report(
        &app,
        "s-2",
        json!({"event": "started", "source": "clear"}),
        &own,
        &token,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let run = run_becomes(&app, &id, |r| r["session"]["agent_session"] == "s-2").await;
    assert_eq!(run["sessions"].as_array().unwrap().len(), 2);
    // a new session of Pinrail's
    let second = run["session"]["id"].as_str().unwrap().to_string();
    assert!(second.starts_with("ses_") && second != first, "{run}");
    let presence = common::db(&app)
        .presence("claude-code", &first)
        .unwrap()
        .unwrap();
    assert_eq!(
        (presence.state.as_str(), presence.stop_reason.as_deref()),
        ("stopped", Some("cleared"))
    );

    // a nested agent that inherited the token neither moves the run nor is
    // refused: its token is ignored
    let nested = (own.0 + 1_000_000, "0".to_string());
    for event in [
        json!({"event": "started", "source": "startup"}),
        json!({"event": "working"}),
    ] {
        let (status, _) = report(&app, "s-nested", event, &nested, &token).await;
        assert_eq!(status, StatusCode::NO_CONTENT);
    }
    let (_, run) = call(&app, "GET", &format!("/api/v1/runs/{id}"), None).await;
    assert_eq!(run["session"]["id"], second.as_str());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_claude_code_start_has_pinrails_session_id_and_the_one_it_chose() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let session = started["session"]["id"].as_str().unwrap();
    assert!(session.starts_with("ses_"), "{started}");
    // the agent's own id is the one Pinrail passed it, and it may read the
    // files attached to sessions
    let argv = argv(&folder).await;
    assert!(argv.starts_with(&files_flag(&app)), "{argv}");
    let chosen = argv
        .lines()
        .skip_while(|a| *a != "--session-id")
        .nth(1)
        .unwrap();
    assert_eq!(started["session"]["agent_session"], chosen, "{started}");
    let (status, shown) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{session}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{shown}");
    assert_eq!(shown["session"]["agent_session"], chosen);
    assert_eq!(shown["session"]["resume"]["resume"], true);
    // the list has it before the agent reports
    let (_, listed) = call(&app, "GET", "/api/v1/sessions", None).await;
    assert!(
        listed["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .any(|s| s["id"] == session),
        "{listed}"
    );

    // the agent's reports name the session by its own id
    let token = token(&folder).await;
    let id = started["run"]["id"].as_str().unwrap();
    let own = common::db(&app).run(id).unwrap().unwrap().process.unwrap();
    let (status, _) = report(&app, chosen, json!({"event": "working"}), &own, &token).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, shown) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{session}"),
        None,
    )
    .await;
    assert_eq!(shown["session"]["presence"]["state"], "working", "{shown}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_chooses_its_session_id_gives_it_with_its_first_report() {
    let app = linked_as(&["claude", "codex"]).await;
    let folder = folder(&app, "app");
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "codex", "folder": folder})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    // the session is there at once, without the agent's id
    let session = started["session"]["id"].as_str().unwrap().to_string();
    assert!(session.starts_with("ses_"), "{started}");
    assert!(started["session"]["agent_session"].is_null(), "{started}");
    let path = format!("/api/v1/sessions/codex/{session}");
    let (status, shown) = call(&app, "GET", &path, None).await;
    assert_eq!(status, StatusCode::OK, "{shown}");
    assert!(shown["session"]["agent_session"].is_null());
    assert_eq!(shown["session"]["resume"]["resume"], false);

    // the run's first report names it
    let id = started["run"]["id"].as_str().unwrap().to_string();
    let token = token(&folder).await;
    let own = common::db(&app).run(&id).unwrap().unwrap().process.unwrap();
    let mut body = json!({"event": "started", "source": "startup",
                          "process": {"pid": own.0, "started": own.1}});
    let (status, answer) = call_as(
        &app,
        "POST",
        "/api/v1/sessions/codex/019a-codex-own/reports",
        Some(body.clone()),
        &[("authorization", &format!("Run {token}"))],
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{answer}");
    let (_, shown) = call(&app, "GET", &path, None).await;
    assert_eq!(
        shown["session"]["agent_session"], "019a-codex-own",
        "{shown}"
    );
    assert_eq!(shown["session"]["resume"]["resume"], true);
    let (_, run) = call(&app, "GET", &format!("/api/v1/runs/{id}"), None).await;
    assert_eq!(run["session"]["id"], session.as_str(), "{run}");
    assert_eq!(run["sessions"].as_array().unwrap().len(), 1, "{run}");

    // what the agent sends later, without the token, reaches that session
    let (status, _) = call_as(
        &app,
        "POST",
        "/api/v1/sessions/codex/019a-codex-own/status",
        Some(json!({"text": "Reading the code"})),
        &[],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (_, shown) = call(&app, "GET", &path, None).await;
    assert_eq!(shown["statuses"][0]["text"], "Reading the code", "{shown}");

    // another report of another session from the run is refused
    body["event"] = json!("working");
    let (status, answer) = call_as(
        &app,
        "POST",
        "/api/v1/sessions/codex/019a-codex-other/reports",
        Some(body),
        &[("authorization", &format!("Run {token}"))],
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN, "{answer}");
    assert_eq!(answer["error"], "run_mismatch");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_whose_agent_never_gave_its_id_is_not_resumed() {
    let app = linked_as(&["claude", "codex"]).await;
    let folder = folder(&app, "app");
    std::fs::write(std::path::Path::new(&folder).join("exit"), "0").unwrap();
    let (_, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "codex", "folder": folder})),
    )
    .await;
    run_becomes(&app, started["run"]["id"].as_str().unwrap(), |r| {
        r["state"] == "ended"
    })
    .await;
    let session = started["session"]["id"].as_str().unwrap();
    let (status, answer) = resume(&app, "codex", session).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
    assert_eq!(answer["error"], "not_resumable");
    assert_eq!(
        answer["message"],
        "Pinrail does not know the agent's own id for this session."
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_agents_pinrail_can_start_are_listed_with_their_versions() {
    let hosts = tempfile::tempdir().unwrap();
    let registration = common::host(hosts.path());
    // Claude Code, agy, Grok, Copilot, Pi, Cursor and OpenCode are installed,
    // and Codex is not
    let bin = hosts.path().join("versions");
    common::program(&bin, "claude", "echo '2.1.325 (Claude Code)'");
    common::program(&bin, "agy", "echo '1.5.12'");
    common::program(&bin, "grok", "echo 'grok 1.0.89 (28be5bb1bf65) [stable]'");
    common::program(&bin, "copilot", "echo 'GitHub Copilot CLI 1.0.114.'");
    common::program(&bin, "pi", "echo '1.5.2'");
    common::program(&bin, "cursor-agent", "echo '2026.11.19-f005e9d'");
    common::program(&bin, "opencode", "echo 'opencode v2.0.20'");
    let app = common::app_with(|config| {
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
        config
            .run_env
            .insert("PATH".into(), common::path_with(&bin));
    });
    runtime::watch(app.state.clone());
    let deadline = Instant::now() + Duration::from_secs(10);
    while app.state.runtime().status()["state"] != "ready" {
        assert!(Instant::now() < deadline, "the host did not connect");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let (status, body) = call(&app, "GET", "/api/v1/agents/startable", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let agents = body["agents"].as_array().unwrap();
    let agent = |id: &str| agents.iter().find(|a| a["id"] == id).cloned().unwrap();
    assert_eq!(agent("claude-code")["installed"], true);
    assert_eq!(agent("claude-code")["version"], "2.1.325");
    assert_eq!(agent("claude-code")["name"], "Claude Code");
    assert_eq!(agent("codex")["installed"], false);
    assert_eq!(agent("codex")["version"], Value::Null);
    assert_eq!(agent("antigravity")["version"], "1.5.12");
    assert_eq!(agent("antigravity")["name"], "Antigravity CLI");
    assert_eq!(agent("grok")["version"], "1.0.89");
    assert_eq!(agent("grok")["name"], "Grok CLI");
    assert_eq!(agent("copilot")["version"], "1.0.114");
    assert_eq!(agent("copilot")["name"], "Copilot CLI");
    assert_eq!(agent("copilot")["names_session"], true);
    assert_eq!(agent("pi")["version"], "1.5.2");
    assert_eq!(agent("pi")["names_session"], true);
    assert_eq!(agent("cursor")["version"], "2026.11.19-f005e9d");
    assert_eq!(agent("cursor")["names_session"], true);
    assert_eq!(agent("opencode")["version"], "2.0.20");
    assert_eq!(agent("opencode")["names_session"], true);
    assert_eq!(agent("opencode")["installs"], "plugin");
    // what Report status installs for each, which the start names
    assert_eq!(agent("pi")["installs"], "extension");
    assert_eq!(agent("copilot")["installs"], "hooks");
    // Pinrail chooses Claude Code's session id; agy tells it with a hook
    assert_eq!(agent("claude-code")["names_session"], true);
    assert_eq!(agent("antigravity")["names_session"], false);
    assert_eq!(agent("grok")["names_session"], true);
    // only agents Pinrail starts are listed
    let mut ids: Vec<_> = agents.iter().map(|a| a["id"].as_str().unwrap()).collect();
    ids.sort();
    assert_eq!(
        ids,
        [
            "antigravity",
            "claude-code",
            "codex",
            "copilot",
            "cursor",
            "grok",
            "opencode",
            "pi"
        ]
    );
    assert!(agents.iter().all(|a| a["preferred"] == false));

    // the installed agent with the most sessions is preferred, whether or
    // not Pinrail started them, over the one started last
    for (agent, session) in [
        ("grok", "s-1"),
        ("grok", "s-2"),
        ("codex", "s-3"),
        ("codex", "s-4"),
        ("codex", "s-5"),
    ] {
        let body = json!({"kind": "step", "text": "working"});
        let path = format!("/api/v1/sessions/{agent}/{session}/status");
        let (status, answer) = call(&app, "POST", &path, Some(body)).await;
        assert!(status.is_success(), "{answer}");
    }
    let work = folder(&app, "app");
    let body = json!({"host": "local", "agent": "claude-code", "folder": work});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let (_, body) = call(&app, "GET", "/api/v1/agents/startable", None).await;
    let agents = body["agents"].as_array().unwrap();
    let preferred: Vec<_> = agents
        .iter()
        .filter(|a| a["preferred"] == true)
        .map(|a| &a["id"])
        .collect();
    // Codex has more sessions, but is not installed
    assert_eq!(preferred, ["grok"]);

    // the count is kept until the next start
    for session in ["s-6", "s-7", "s-8"] {
        let body = json!({"kind": "step", "text": "working"});
        let path = format!("/api/v1/sessions/pi/{session}/status");
        let (status, answer) = call(&app, "POST", &path, Some(body)).await;
        assert!(status.is_success(), "{answer}");
    }
    let preferred = |body: Value| -> Vec<Value> {
        let agents = body["agents"].as_array().unwrap();
        agents
            .iter()
            .filter(|a| a["preferred"] == true)
            .map(|a| a["id"].clone())
            .collect()
    };
    let (_, body) = call(&app, "GET", "/api/v1/agents/startable", None).await;
    assert_eq!(preferred(body), ["grok"]);
    let body = json!({"host": "local", "agent": "claude-code", "folder": work});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let (_, body) = call(&app, "GET", "/api/v1/agents/startable", None).await;
    assert_eq!(preferred(body), ["pi"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn recent_folders_come_most_recent_first_with_their_repository_and_branch() {
    let app = linked().await;
    let api = folder(&app, "api");
    std::fs::create_dir_all(format!("{api}/.git")).unwrap();
    std::fs::write(format!("{api}/.git/HEAD"), "ref: refs/heads/fix-login\n").unwrap();
    let web = folder(&app, "web");
    let gone = folder(&app, "gone");

    for (session, folder, repo) in [("s-gone", &gone, "acme/old"), ("s-api", &api, "acme/api")] {
        let body = json!({"kind": "step", "text": "working",
                          "origin": {"repo": repo, "folder": folder}});
        let (status, answer) = call(
            &app,
            "POST",
            &format!("/api/v1/sessions/claude-code/{session}/status"),
            Some(body),
        )
        .await;
        assert!(status.is_success(), "{answer}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    // a run in a folder no session has reported yet, started last
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": web})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    std::fs::remove_dir_all(&gone).unwrap();

    let (status, body) = call(&app, "GET", "/api/v1/folders/recent", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let folders = body["folders"].as_array().unwrap();
    let names: Vec<&str> = folders
        .iter()
        .map(|f| f["folder"].as_str().unwrap())
        .collect();
    assert_eq!(names, [web.as_str(), api.as_str(), gone.as_str()]);
    assert_eq!(folders[1]["repo"], "acme/api");
    assert_eq!(folders[1]["branch"], "fix-login");
    assert_eq!(folders[1]["exists"], true);
    assert_eq!(folders[0]["repo"], Value::Null);
    assert_eq!(folders[2]["exists"], false);
}

#[tokio::test(flavor = "multi_thread")]
async fn recent_folders_include_the_ones_agents_worked_in_before_pinrail_saw_them() {
    // a home folder where Claude Code worked in two projects
    let home = tempfile::tempdir().unwrap();
    let project = |name: &str| {
        let folder = home.path().join("code").join(name);
        std::fs::create_dir_all(&folder).unwrap();
        folder.to_string_lossy().into_owned()
    };
    let (shop, api) = (project("shop"), project("api"));
    std::fs::create_dir_all(format!("{api}/.git")).unwrap();
    std::fs::write(format!("{api}/.git/HEAD"), "ref: refs/heads/main\n").unwrap();
    for (name, folder) in [("shop", &shop), ("api", &api)] {
        let sessions = home.path().join(".claude/projects").join(name);
        std::fs::create_dir_all(&sessions).unwrap();
        // as JSON writes it: a folder on Windows has backslashes to escape
        std::fs::write(
            sessions.join("one.jsonl"),
            format!("{}\n", json!({"type": "user", "cwd": folder})),
        )
        .unwrap();
    }
    let history = home.path().to_path_buf();
    let app = common::app_with(|config| config.agent_history = Some(history));

    // Pinrail has seen one of them itself, with its repository
    let body = json!({"kind": "step", "text": "working",
                      "origin": {"repo": "acme/api", "folder": api}});
    let (status, answer) = call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/s-api/status",
        Some(body),
    )
    .await;
    assert!(status.is_success(), "{answer}");

    let (status, body) = call(&app, "GET", "/api/v1/folders/recent", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let folders = body["folders"].as_array().unwrap();
    let of = |folder: &str| -> Vec<&Value> {
        folders.iter().filter(|f| f["folder"] == folder).collect()
    };
    // the one only an agent's history names says which agent
    let [suggested] = of(&shop)[..] else {
        panic!("{body}")
    };
    assert_eq!(suggested["agent"], "claude-code");
    assert_eq!(suggested["exists"], true);
    assert_eq!(suggested["repo"], Value::Null);
    assert!(suggested["used_at"].is_string(), "{suggested}");
    // the one Pinrail has seen is listed once, as Pinrail knows it
    let [seen] = of(&api)[..] else {
        panic!("{body}")
    };
    assert_eq!(seen["repo"], "acme/api");
    assert_eq!(seen["agent"], Value::Null);
}

#[tokio::test(flavor = "multi_thread")]
async fn recent_folders_leave_out_a_temporary_folder_pinrail_saw() {
    let home = tempfile::tempdir().unwrap();
    let project = home.path().join("code/api");
    std::fs::create_dir_all(&project).unwrap();
    // a scratch folder outside the home folder, as an agent's one-off is
    let scratch = tempfile::tempdir().unwrap();
    let history = home.path().to_path_buf();
    let app = common::app_with(|config| config.agent_history = Some(history));

    for (session, folder) in [("s-api", project.as_path()), ("s-tmp", scratch.path())] {
        let body = json!({"kind": "step", "text": "working",
                          "origin": {"folder": folder.to_string_lossy()}});
        let (status, answer) = call(
            &app,
            "POST",
            &format!("/api/v1/sessions/claude-code/{session}/status"),
            Some(body),
        )
        .await;
        assert!(status.is_success(), "{answer}");
    }

    let (status, body) = call(&app, "GET", "/api/v1/folders/recent", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let folders: Vec<&str> = body["folders"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|f| f["folder"].as_str())
        .collect();
    assert_eq!(folders, [project.to_string_lossy()], "{body}");
}

#[tokio::test(flavor = "multi_thread")]
async fn recent_folders_leave_out_the_worktrees_agents_make_for_themselves() {
    let home = tempfile::tempdir().unwrap();
    let folder = |path: &str| {
        let folder = home.path().join(path);
        std::fs::create_dir_all(&folder).unwrap();
        folder.to_string_lossy().into_owned()
    };
    let project = folder("code/api");
    let claude_worktree = folder("code/api/.claude/worktrees/agent-a1b2c3");
    let codex_worktree = folder(".codex/worktrees/8f2e/api");
    // a worktree the person made is a project of theirs
    let own_worktree = folder("code/api-feature");
    // Claude Code's history names a worktree a subagent worked in
    let sessions = home.path().join(".claude/projects/subagent");
    std::fs::create_dir_all(&sessions).unwrap();
    std::fs::write(
        sessions.join("one.jsonl"),
        format!("{}\n", json!({"type": "user", "cwd": codex_worktree})),
    )
    .unwrap();
    let history = home.path().to_path_buf();
    let app = common::app_with(|config| config.agent_history = Some(history));

    for (session, folder) in [
        ("s-api", &project),
        ("s-feature", &own_worktree),
        ("s-subagent", &claude_worktree),
    ] {
        let body = json!({"kind": "step", "text": "working", "origin": {"folder": folder}});
        let (status, answer) = call(
            &app,
            "POST",
            &format!("/api/v1/sessions/claude-code/{session}/status"),
            Some(body),
        )
        .await;
        assert!(status.is_success(), "{answer}");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let (status, body) = call(&app, "GET", "/api/v1/folders/recent", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    let folders: Vec<&str> = body["folders"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|f| f["folder"].as_str())
        .collect();
    assert_eq!(folders, [own_worktree.as_str(), project.as_str()], "{body}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_agents_list_is_kept_and_checked_again_only_when_due() {
    let hosts = tempfile::tempdir().unwrap();
    let registration = common::host(hosts.path());
    // the stand-in Claude Code counts each time its version is read
    let bin = hosts.path().join("counting");
    let checks = hosts.path().join("checks");
    // it counts beside the folder it is run from, so the script stays the
    // same for every run of the test
    common::program(
        &bin,
        "claude",
        "echo x >> \"$(dirname \"$0\")/../checks\"\necho '2.1.325 (Claude Code)'",
    );
    let app = common::app_with(|config| {
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
        config
            .run_env
            .insert("PATH".into(), common::path_with(&bin));
    });
    runtime::watch(app.state.clone());
    let counted = || {
        std::fs::read_to_string(&checks)
            .map(|t| t.lines().count())
            .unwrap_or(0)
    };
    let becomes = |n: usize| {
        let deadline = Instant::now() + Duration::from_secs(10);
        async move {
            while counted() != n {
                assert!(
                    Instant::now() < deadline,
                    "checked {} times, not {n}",
                    counted()
                );
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
    };
    // the core checks once the host connects
    becomes(1).await;

    let (status, body) = call(&app, "GET", "/api/v1/agents/startable", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(body["checked_at"].is_string(), "{body}");
    let (_, again) = call(&app, "GET", "/api/v1/agents/startable", None).await;
    assert_eq!(again["checked_at"], body["checked_at"]);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(counted(), 1, "answered from what the host found");

    // a start that finds an agent missing makes the next request check
    let work = folder(&app, "app");
    let (status, _) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "codex", "folder": work})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _) = call(&app, "GET", "/api/v1/agents/startable", None).await;
    assert_eq!(status, StatusCode::OK);
    becomes(2).await;
    let second = checked_after(&app, &body["checked_at"]).await;

    // and so does a request that asks for it
    let (_, _) = call(&app, "GET", "/api/v1/agents/startable?refresh=true", None).await;
    becomes(3).await;
    let third = checked_after(&app, &second).await;
    assert_eq!(counted(), 3);

    // and one that waits for a check answers with what it found: an agent
    // installed since the last check shows at once
    let (status, body) = call(&app, "GET", "/api/v1/agents/startable?fresh=true", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(counted(), 4, "checked before the answer");
    assert_ne!(body["checked_at"], third);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_limits_of_the_installed_agents_are_read_and_kept() {
    let hosts = tempfile::tempdir().unwrap();
    let registration = common::host(hosts.path());
    let bin = hosts.path().join("limits");
    // Grok answers with the file beside its folder, and counts the checks;
    // Antigravity is not signed in
    common::program(
        &bin,
        "grok",
        "[ \"$1\" = usage ] || exit 0\ncd \"$(dirname \"$0\")/..\"\necho x >> asked\ncat answer",
    );
    common::program(
        &bin,
        "agy",
        "echo 'Error: Please sign in to view account usage.' >&2\nexit 1",
    );
    let answer = hosts.path().join("answer");
    let limits = json!({"plan": "Pro", "usedPercent": 40.0, "resetsAt": "2027-01-14T20:19:49Z"});
    std::fs::write(&answer, limits.to_string()).unwrap();
    let app = common::app_with(|config| {
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
        config
            .run_env
            .insert("PATH".into(), common::path_with(&bin));
    });
    let (status, _) = call(&app, "GET", "/api/v1/agents/usage", None).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    runtime::watch(app.state.clone());
    let deadline = Instant::now() + Duration::from_secs(10);
    while app.state.runtime().status()["state"] != "ready" {
        assert!(Instant::now() < deadline, "the host did not connect");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let (status, body) = call(&app, "GET", "/api/v1/agents/usage", None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    // only the installed agents that can tell their limits
    let [agy, grok] = &body["agents"].as_array().unwrap()[..] else {
        panic!("{body}")
    };
    assert_eq!(agy["agent"], "antigravity");
    assert_eq!(agy["status"], "signed_out");
    assert_eq!(agy["limits"], json!([]));
    assert!(agy["message"].is_string(), "{agy}");
    assert_eq!(grok["status"], "ok");
    assert_eq!(grok["plan"], "Pro");
    assert_eq!(
        grok["limits"],
        json!([{"id": "plan", "label": "Plan", "scope": null, "window_minutes": null,
                "used_percent": 40.0, "resets_at": "2027-01-14T20:19:49Z"}])
    );

    // asked again at once, even afresh, it answers with the same check
    std::fs::write(&answer, "busy").unwrap();
    for path in ["/api/v1/agents/usage", "/api/v1/agents/usage?fresh=true"] {
        let (_, again) = call(&app, "GET", path, None).await;
        assert_eq!(again, body);
    }
    let asked = std::fs::read_to_string(hosts.path().join("asked")).unwrap();
    assert_eq!(asked.lines().count(), 1);
}

/// When the agents were checked, once a check after `before` finished.
async fn checked_after(app: &App, before: &Value) -> Value {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let (_, now) = call(app, "GET", "/api/v1/agents/startable", None).await;
        if &now["checked_at"] != before {
            return now["checked_at"].clone();
        }
        assert!(Instant::now() < deadline, "the check did not finish");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_keeps_what_it_was_started_with_and_its_last_output() {
    let app = linked().await;
    let work = folder(&app, "fails");
    // the stand-in agent exits with this code
    std::fs::write(format!("{work}/exit"), "3").unwrap();
    let body = json!({"agent": "claude-code", "folder": work, "task": "fix the login",
                      "args": ["--model", "opus"]});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let id = started["run"]["id"].as_str().unwrap().to_string();
    let run = run_becomes(&app, &id, |run| run["state"] == "ended").await;
    assert_eq!(run["exit_code"], 3, "{run}");
    assert_eq!(run["task"], "fix the login");
    assert_eq!(run["args"], json!(["--model", "opus"]));

    // only the person reads a terminal
    let path = format!("/api/v1/runs/{id}/output?lines=20");
    let (status, _) = call_as(&app, "GET", &path, None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, output) = call(&app, "GET", &path, None).await;
    assert_eq!(status, StatusCode::OK, "{output}");
    assert_eq!(output["text"], "stand-in agent starting");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_started_agent_reads_a_pinrail_note_before_its_first_task() {
    let app = linked().await;
    let work = folder(&app, "app");
    std::fs::write(format!("{work}/records"), "").unwrap();
    let body = json!({"agent": "claude-code", "folder": work, "task": "fix the login"});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let argv = first_task_in(&work, "fix the login").await;
    let note = argv.find("<pinrail>").expect(&argv);
    assert!(argv[note..].contains("pinrail items show"), "{argv}");
    assert!(
        argv[note..].contains("</pinrail>\n\nfix the login"),
        "{argv}"
    );
    // the run keeps the task as the person wrote it
    let id = started["run"]["id"].as_str().unwrap();
    let (_, run) = call(&app, "GET", &format!("/api/v1/runs/{id}"), None).await;
    assert_eq!(run["task"], "fix the login", "{run}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_started_by_another_reads_which_session_gave_it_the_task() {
    let app = linked().await;
    let parent = parent_session(&app).await;
    let work = folder(&app, "app");
    std::fs::write(format!("{work}/records"), "").unwrap();
    let body = json!({"agent": "claude-code", "folder": work, "task": "fix the login",
                      "parent": {"agent": "claude-code", "session": "parent-1"}});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let argv = first_task_in(&work, "fix the login").await;
    assert_eq!(argv.matches("<pinrail>").count(), 1, "{argv}");
    let line = format!(
        "The agent of the session \"Delegate the fix\" ({parent}), which started this session, \
         sent this message. The person did not write it"
    );
    assert!(argv.contains(&line), "{argv}");
    assert!(argv.contains("</pinrail>\n\nfix the login"), "{argv}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_started_with_a_shared_tab_reads_it_in_the_first_note() {
    let app = linked().await;
    let work = folder(&app, "app");
    std::fs::write(format!("{work}/records"), "").unwrap();
    let body = json!({"agent": "claude-code", "folder": work, "task": "fix the login",
                      "browser_tab": {"tab": 7, "url": "http://localhost:5173/", "title": "Shop",
                                      "browser": "Firefox"}});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let argv = first_task_in(&work, "fix the login").await;
    // one note, with the session's introduction and the tab
    assert_eq!(argv.matches("<pinrail>").count(), 1, "{argv}");
    let note = &argv[argv.find("<pinrail>").unwrap()..];
    assert!(note.contains("pinrail items show"), "{argv}");
    assert!(
        note.contains(
            "Sent from the shared tab \"Shop\" (http://localhost:5173/; read only, light capture, in Firefox).\n\
             Read it with `pinrail browser`"
        ),
        "{argv}"
    );
    assert!(note.contains("</pinrail>\n\nfix the login"), "{argv}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_started_on_a_work_item_reads_a_note_that_names_it() {
    let app = linked().await;
    let work = folder(&app, "app");
    let (_, item) = call(
        &app,
        "POST",
        "/api/v1/items",
        Some(json!({"repo": "forgeplane/app", "title": "Fix the login"})),
    )
    .await;
    let key = item["key"].as_str().unwrap().to_string();
    std::fs::write(format!("{work}/records"), "").unwrap();
    let body =
        json!({"agent": "claude-code", "folder": work, "task": "Fix the login", "item": key});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let argv = first_task_in(&work, "Fix the login").await;
    assert!(argv.contains("<pinrail>"), "{argv}");
    // a task typed into an agent behind a batch file, on Windows, gets the
    // note of any new session, which tells how to read a key but names none
    if !cfg!(windows) {
        assert!(
            argv.contains(&format!("pinrail items done {key}")),
            "{argv}"
        );
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_started_without_a_task_is_given_no_note() {
    let app = linked().await;
    let work = folder(&app, "app");
    let body = json!({"agent": "claude-code", "folder": work});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    assert!(!argv(&work).await.contains("<pinrail>"));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_ended_run_gives_its_screen_as_a_paint_with_its_size() {
    let app = linked().await;
    let work = folder(&app, "ends");
    std::fs::write(format!("{work}/exit"), "0").unwrap();
    let body = json!({"agent": "claude-code", "folder": work, "cols": 132, "rows": 40});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let id = started["run"]["id"].as_str().unwrap().to_string();
    run_becomes(&app, &id, |run| run["state"] == "ended").await;

    let path = format!("/api/v1/runs/{id}/screen");
    let (status, _) = call_as(&app, "GET", &path, None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, screen) = call(&app, "GET", &path, None).await;
    assert_eq!(status, StatusCode::OK, "{screen}");
    assert!(
        screen["paint"]
            .as_str()
            .unwrap()
            .contains("stand-in agent starting"),
        "{screen}"
    );
    assert_eq!(
        (screen["cols"].as_u64(), screen["rows"].as_u64()),
        (Some(132), Some(40))
    );
}

/// Starts the stand-in `claude` in `folder` and waits until it exited on
/// its own, as a stopped session. Returns the session's id.
async fn stopped_session(app: &App, folder: &str) -> String {
    std::fs::write(std::path::Path::new(folder).join("exit"), "0").unwrap();
    let (status, started) = call(
        app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    run_becomes(app, started["run"]["id"].as_str().unwrap(), |r| {
        r["state"] == "ended"
    })
    .await;
    std::fs::remove_file(std::path::Path::new(folder).join("exit")).unwrap();
    std::fs::remove_file(std::path::Path::new(folder).join("argv")).unwrap();
    started["session"]["id"].as_str().unwrap().to_string()
}

async fn resume(app: &App, agent: &str, session: &str) -> (StatusCode, Value) {
    call(
        app,
        "POST",
        &format!("/api/v1/sessions/{agent}/{session}/resume"),
        Some(json!({"cols": 80, "rows": 24})),
    )
    .await
}

/// The rule that lets Claude Code read the files attached to sessions, as
/// the stand-in agent writes it in its argv.
fn files_flag(app: &App) -> String {
    let rule = common::read_rule(&app.dir.path().join("sessions"));
    format!(
        "--settings\n{}\n",
        serde_json::json!({ "permissions": { "allow": [rule] } })
    )
}

/// What the stand-in agent got its first task in: its arguments, or on
/// Windows, where the note's line breaks keep the task off the command
/// line of the batch file it is, as npm installs agents, what was typed
/// into it once it was idle, up to `task`. The folder needs a file named
/// records before the start.
async fn first_task_in(folder: &str, task: &str) -> String {
    let argv = argv(folder).await;
    if !cfg!(windows) {
        return argv;
    }
    let path = std::path::Path::new(folder);
    common::record(path, "state=idle:app=claude-code").await;
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let heard = std::fs::read_to_string(path.join("heard")).unwrap_or_default();
        if heard.contains(task) || Instant::now() > deadline {
            return heard;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

async fn argv(folder: &str) -> String {
    let path = std::path::Path::new(folder).join("argv");
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Ok(text) = std::fs::read_to_string(&path)
            && !text.is_empty()
        {
            return text;
        }
        assert!(Instant::now() < deadline, "the agent wrote no argv");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_person_resumes_a_stopped_session_in_its_folder() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let session = stopped_session(&app, &folder).await;

    let (status, resumed) = resume(&app, "claude-code", &session).await;
    assert_eq!(status, StatusCode::CREATED, "{resumed}");
    let run = &resumed["run"];
    assert_eq!(run["kind"], "resume");
    assert_eq!(run["folder"], folder.as_str());
    assert_eq!(run["session"]["id"], session.as_str());
    // the agent resumes it by its own id
    let own = run["session"]["agent_session"].as_str().unwrap();
    assert_eq!(
        argv(&folder).await,
        format!("{}--resume\n{own}\n", files_flag(&app))
    );

    // a running session is not resumed twice
    let (status, again) = resume(&app, "claude-code", &session).await;
    assert_eq!(status, StatusCode::CONFLICT, "{again}");
    assert_eq!(again["error"], "already_running");
    assert_eq!(again["run"]["id"], run["id"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn two_resumes_at_once_start_one_run() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let session = stopped_session(&app, &folder).await;

    let (first, second) = tokio::join!(
        resume(&app, "claude-code", &session),
        resume(&app, "claude-code", &session)
    );
    // the second either joins the first while it starts, or finds it running
    for (status, answer) in [&first, &second] {
        assert!(
            *status == StatusCode::CREATED || *status == StatusCode::CONFLICT,
            "{answer}"
        );
    }
    assert_eq!(first.1["run"]["id"], second.1["run"]["id"]);
    let (_, runs) = call(
        &app,
        "GET",
        &format!("/api/v1/runs?session=claude-code/{session}"),
        None,
    )
    .await;
    let resumes = runs["runs"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|r| r["kind"] == "resume")
        .count();
    assert_eq!(resumes, 1, "{runs}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_resumed_agent_that_fails_at_once_ends_as_resume_failed() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let session = stopped_session(&app, &folder).await;
    std::fs::write(std::path::Path::new(&folder).join("exit"), "1").unwrap();

    let (status, resumed) = resume(&app, "claude-code", &session).await;
    assert_eq!(status, StatusCode::CREATED, "{resumed}");
    let run = run_becomes(&app, resumed["run"]["id"].as_str().unwrap(), |r| {
        r["state"] == "ended"
    })
    .await;
    assert_eq!(run["end_reason"], "resume_failed", "{run}");
    assert_eq!(run["exit_code"], 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_resume_that_cannot_happen_answers_with_its_reason() {
    let app = linked().await;

    // the folder is gone
    let gone = folder(&app, "gone");
    let session = stopped_session(&app, &gone).await;
    std::fs::remove_dir_all(&gone).unwrap();
    let (status, answer) = resume(&app, "claude-code", &session).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
    assert_eq!(answer["error"], "folder_missing");
    assert!(
        answer["message"].as_str().unwrap().contains(&gone),
        "{answer}"
    );

    // a session Pinrail never heard of
    let (status, _) = resume(&app, "claude-code", "no-such-session").await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // an agent Pinrail cannot resume
    let here = folder(&app, "here");
    let (status, _) = call(
        &app,
        "POST",
        "/api/v1/sessions/gemini/g-1/reports",
        Some(
            json!({"event": "started", "at": chrono::Utc::now().to_rfc3339(),
                    "origin": {"folder": here}}),
        ),
    )
    .await;
    assert!(status.is_success(), "{status}");
    let gemini = common::sid(&app, "gemini", "g-1");
    let (status, answer) = resume(&app, "gemini", &gemini).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
    assert_eq!(answer["error"], "not_resumable");

    // the session runs in a terminal outside Pinrail: this test's process
    let pid = std::process::id();
    let started = pinrail_runtime::process::process(pid).unwrap().started;
    let (status, _) = call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/c-outside/reports",
        Some(
            json!({"event": "prompt", "at": chrono::Utc::now().to_rfc3339(),
                    "process": {"pid": pid, "started": started},
                    "origin": {"folder": here}}),
        ),
    )
    .await;
    assert!(status.is_success(), "{status}");
    let outside = common::sid(&app, "claude-code", "c-outside");
    let (status, answer) = resume(&app, "claude-code", &outside).await;
    assert_eq!(status, StatusCode::CONFLICT, "{answer}");
    assert_eq!(answer["error"], "already_running");
    assert_eq!(
        answer["message"],
        "This session is already running in another terminal."
    );
    assert!(answer["run"].is_null(), "{answer}");
    // the answer names the process that holds it, and whether the agent can
    // be resumed while it runs there
    assert_eq!(answer["process"]["pid"], pid, "{answer}");
    assert_eq!(answer["anyway"], true, "{answer}");
}

async fn resume_anyway(app: &App, agent: &str, session: &str) -> (StatusCode, Value) {
    call(
        app,
        "POST",
        &format!("/api/v1/sessions/{agent}/{session}/resume"),
        Some(json!({"cols": 80, "rows": 24, "anyway": true})),
    )
    .await
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_running_in_another_terminal_is_resumed_when_asked_to_anyway() {
    let app = linked().await;
    let folder = folder(&app, "outside");
    // the session runs in a terminal outside Pinrail: this test's process
    let pid = std::process::id();
    let started = pinrail_runtime::process::process(pid).unwrap().started;
    let (status, _) = call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/c-outside/reports",
        Some(
            json!({"event": "prompt", "at": chrono::Utc::now().to_rfc3339(),
                    "process": {"pid": pid, "started": started},
                    "origin": {"folder": folder}}),
        ),
    )
    .await;
    assert!(status.is_success(), "{status}");

    let outside = common::sid(&app, "claude-code", "c-outside");
    let (status, resumed) = resume_anyway(&app, "claude-code", &outside).await;
    assert_eq!(status, StatusCode::CREATED, "{resumed}");
    assert_eq!(resumed["run"]["kind"], "resume");
    assert_eq!(
        argv(&folder).await,
        format!("{}--resume\nc-outside\n", files_flag(&app))
    );

    // a session Pinrail runs is never resumed twice, anyway or not
    let (status, again) = resume_anyway(&app, "claude-code", &outside).await;
    assert_eq!(status, StatusCode::CONFLICT, "{again}");
    assert_eq!(again["run"]["id"], resumed["run"]["id"]);
    assert_eq!(again["anyway"], false, "{again}");

    // Codex is not yet known to share a session between two processes
    let (status, _) = call(
        &app,
        "POST",
        "/api/v1/sessions/codex/x-outside/reports",
        Some(
            json!({"event": "prompt", "at": chrono::Utc::now().to_rfc3339(),
                    "process": {"pid": pid, "started": started},
                    "origin": {"folder": folder}}),
        ),
    )
    .await;
    assert!(status.is_success(), "{status}");
    let x_outside = common::sid(&app, "codex", "x-outside");
    let (status, refused) = resume_anyway(&app, "codex", &x_outside).await;
    assert_eq!(status, StatusCode::CONFLICT, "{refused}");
    assert_eq!(refused["anyway"], false, "{refused}");
}

/// This test's process, for an agent in a terminal outside Pinrail.
fn outside_process() -> (i64, String) {
    let pid = std::process::id();
    let started = pinrail_runtime::process::process(pid).unwrap().started;
    (i64::from(pid), started)
}

/// A hook's report from an agent that runs outside Pinrail.
async fn report_outside(
    app: &App,
    agent_session: &str,
    event: &str,
    process: &(i64, String),
    folder: &str,
) {
    let (status, answer) = call(
        app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{agent_session}/reports"),
        Some(
            json!({"event": event, "at": chrono::Utc::now().to_rfc3339(),
                    "process": {"pid": process.0, "started": process.1},
                    "origin": {"folder": folder}}),
        ),
    )
    .await;
    assert!(status.is_success(), "{status} {answer}");
}

fn presence(app: &App, session: &str) -> pinrail_core::db::PresenceRow {
    common::db(app)
        .presence("claude-code", session)
        .unwrap()
        .unwrap()
}

async fn stopped(app: &App, session: &str) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while presence(app, session).state != "stopped" {
        assert!(Instant::now() < deadline, "{:?}", presence(app, session));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// A session of the agent `process` outside Pinrail, which works, opened in
/// Pinrail too: the session's id and its run's.
async fn opened_in_both(app: &App, process: &(i64, String), folder: &str) -> (String, String) {
    report_outside(app, "c-both", "prompt", process, folder).await;
    let session = common::sid(app, "claude-code", "c-both");
    let (status, resumed) = resume_anyway(app, "claude-code", &session).await;
    assert_eq!(status, StatusCode::CREATED, "{resumed}");
    token(folder).await;
    (session, resumed["run"]["id"].as_str().unwrap().to_string())
}

async fn stop_run(app: &App, run: &str) {
    let (status, _) = call(app, "POST", &format!("/api/v1/runs/{run}/stop"), None).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    run_becomes(app, run, |r| r["state"] == "ended").await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_goes_on_in_pinrail_after_its_other_terminal_closes() {
    let app = linked().await;
    let folder = folder(&app, "both");
    let outside = outside_process();
    let (session, run) = opened_in_both(&app, &outside, &folder).await;

    // the end of the other terminal's agent ends the turn it worked on
    report_outside(&app, "c-both", "ended", &outside, &folder).await;
    let now = presence(&app, &session);
    assert_eq!((now.state.as_str(), now.stop_reason), ("idle", None));
    let own = common::db(&app).run(&run).unwrap().unwrap().process;
    assert_eq!(now.pid, own.map(|p| p.0));

    stop_run(&app, &run).await;
    stopped(&app, &session).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_goes_on_in_pinrail_after_its_other_agent_is_killed() {
    let app = linked().await;
    let folder = folder(&app, "killed");
    // a process that no longer runs: this pid with another start
    let killed = (i64::from(std::process::id()), "long ago".to_string());
    let (session, run) = opened_in_both(&app, &killed, &folder).await;

    let nowhere = app.dir.path().join("nowhere");
    let check = || {
        let now = chrono::Utc::now();
        app.state.reviews().check_presence(&nowhere, now).unwrap();
    };
    check();
    assert_eq!(presence(&app, &session).state, "idle");

    stop_run(&app, &run).await;
    stopped(&app, &session).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_report_from_another_terminal_leaves_the_state_to_the_run_s_agent() {
    let app = linked().await;
    let folder = folder(&app, "records");
    std::fs::write(std::path::Path::new(&folder).join("records"), "").unwrap();
    let killed = (i64::from(std::process::id()), "long ago".to_string());
    let (session, run) = opened_in_both(&app, &killed, &folder).await;
    let own = common::db(&app).run(&run).unwrap().unwrap().process;
    let own = own.map(|p| p.0);

    // the run's agent asks a question in its terminal, and then a hook of
    // the other terminal's agent reports
    common::record(
        std::path::Path::new(&folder),
        "state=blocked:kind=question:app=claude-code",
    )
    .await;
    let deadline = Instant::now() + Duration::from_secs(10);
    while presence(&app, &session).state != "needs_input" {
        assert!(Instant::now() < deadline, "{:?}", presence(&app, &session));
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    report_outside(&app, "c-both", "working", &killed, &folder).await;
    assert_eq!(presence(&app, &session).pid, own);

    let nowhere = app.dir.path().join("nowhere");
    let now = chrono::Utc::now();
    app.state.reviews().check_presence(&nowhere, now).unwrap();
    assert_eq!(presence(&app, &session).state, "needs_input");
    stop_run(&app, &run).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_goes_on_in_its_other_terminal_after_its_run_stops() {
    let app = linked().await;
    let folder = folder(&app, "reverse");
    let outside = outside_process();
    let (session, run) = opened_in_both(&app, &outside, &folder).await;
    // the run's agent is the last to report
    let token = token(&folder).await;
    let own = common::db(&app).run(&run).unwrap().unwrap().process;
    let own = own.unwrap();
    let working = json!({"event": "working"});
    let (status, _) = report(&app, "c-both", working, &own, &token).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(presence(&app, &session).pid, Some(own.0));

    stop_run(&app, &run).await;
    let deadline = Instant::now() + Duration::from_secs(10);
    while presence(&app, &session).state == "working" {
        assert!(Instant::now() < deadline, "the run's end was not recorded");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let now = presence(&app, &session);
    assert_eq!((now.state.as_str(), now.pid), ("idle", Some(outside.0)));

    report_outside(&app, "c-both", "ended", &outside, &folder).await;
    assert_eq!(presence(&app, &session).state, "stopped");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_in_two_other_terminals_stops_with_the_last_of_them() {
    let app = common::app();
    let folder = folder(&app, "two");
    let first = outside_process();
    // the process that started this test
    let parent = pinrail_runtime::process::process(std::process::id())
        .and_then(|p| pinrail_runtime::process::process(p.parent))
        .unwrap();
    let second = (i64::from(parent.pid), parent.started);
    report_outside(&app, "c-two", "started", &first, &folder).await;
    report_outside(&app, "c-two", "prompt", &second, &folder).await;
    let session = common::sid(&app, "claude-code", "c-two");

    report_outside(&app, "c-two", "ended", &second, &folder).await;
    let now = presence(&app, &session);
    assert_eq!((now.state.as_str(), now.pid), ("idle", Some(first.0)));
    report_outside(&app, "c-two", "ended", &first, &folder).await;
    assert_eq!(presence(&app, &session).state, "stopped");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_agents_a_restart_stopped_are_listed_until_dismissed() {
    let app = common::app();
    let (status, _) = call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/s-rebooted/status",
        Some(json!({"kind": "start", "text": "Fix the login redirect"})),
    )
    .await;
    assert!(status.is_success());
    let db = common::db(&app);
    let session = common::sid(&app, "claude-code", "s-rebooted");
    let now = chrono::Utc::now();
    db.insert_run(
        &pinrail_core::db::NewRun {
            id: "run_rebooted",
            host: "local",
            agent: "claude-code",
            kind: "start",
            folder: "/work",
            argv: &[],
            task: None,
            args: &[],
            created_by: "app",
            token_digest: "d",
            session: Some(&session),
            agent_session: None,
            checkout: None,
            parent: None,
        },
        now,
    )
    .unwrap();
    db.end_run("run_rebooted", "restart", None, None, now)
        .unwrap();

    let (status, listed) = call(&app, "GET", "/api/v1/runtime/restarted", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed["runs"][0]["id"], "run_rebooted");
    assert_eq!(listed["runs"][0]["title"], "Fix the login redirect");
    assert_eq!(listed["runs"][0]["session"]["id"], session.as_str());
    assert_eq!(listed["runs"][0]["session"]["agent_session"], "s-rebooted");

    // the setting turns the offer off
    app.state
        .settings()
        .change(&json!({"runtime": {"after_restart": "off"}}))
        .unwrap();
    let (_, listed) = call(&app, "GET", "/api/v1/runtime/restarted", None).await;
    assert_eq!(listed["runs"], json!([]));
    app.state
        .settings()
        .change(&json!({"runtime": {"after_restart": "ask"}}))
        .unwrap();

    // only the person dismisses them
    let (status, _) = call_as(&app, "DELETE", "/api/v1/runtime/restarted", None, &[]).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    let (status, _) = call(&app, "DELETE", "/api/v1/runtime/restarted", None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, listed) = call(&app, "GET", "/api/v1/runtime/restarted", None).await;
    assert_eq!(listed["runs"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_that_moves_to_a_new_session_stops_the_one_it_left() {
    use pinrail_core::db::{Report, ReportEvent, Source};
    let app = linked().await;
    let folder = folder(&app, "app");
    let (_, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
    )
    .await;
    let id = started["run"]["id"].as_str().unwrap().to_string();
    let first = started["session"]["id"].as_str().unwrap().to_string();
    let token = token(&folder).await;
    let own = common::db(&app).run(&id).unwrap().unwrap().process.unwrap();
    // its state comes from its terminal, as agy's does, and it works
    let now = chrono::Utc::now();
    let working = Report {
        event: ReportEvent::Working,
        at: now,
        process: Some(own.clone()),
        origin: Default::default(),
        transcript_path: None,
        agent_turn: None,
        cut: false,
        source: Source::Terminal,
    };
    app.state
        .reviews()
        .report("claude-code", &first, &working, false, now)
        .unwrap();

    // a session start without a source, as agy's after /clear, moves the
    // run; it fired before the terminal's last record, and arrives after
    // it, as Copilot's start at the first prompt after /clear does
    let fired = (now - chrono::Duration::seconds(1)).to_rfc3339();
    let (status, _) = report(
        &app,
        "s-next",
        json!({"event": "started", "at": fired}),
        &own,
        &token,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    run_becomes(&app, &id, |r| r["session"]["agent_session"] == "s-next").await;
    // and the session it left no longer works
    let presence = common::db(&app)
        .presence("claude-code", &first)
        .unwrap()
        .unwrap();
    assert_eq!(
        (presence.state.as_str(), presence.stop_reason.as_deref()),
        ("stopped", Some("cleared"))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_prompt_with_a_new_id_moves_a_cursor_run_to_its_new_conversation() {
    // Cursor starts a new conversation on /clear without a session start:
    // the first sign is a prompt under the new id
    let app = linked_as(&["cursor-agent"]).await;
    let folder = folder(&app, "app");
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "cursor", "folder": folder})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let id = started["run"]["id"].as_str().unwrap().to_string();
    let first = started["session"]["id"].as_str().unwrap().to_string();
    let token = token(&folder).await;
    let own = common::db(&app).run(&id).unwrap().unwrap().process.unwrap();
    let authorization = format!("Run {token}");
    let (status, _) = call_as(
        &app,
        "POST",
        "/api/v1/sessions/cursor/c-next/reports",
        Some(json!({
            "event": "prompt",
            "detail": {"prompt": "what next?"},
            "process": {"pid": own.0, "started": own.1},
        })),
        &[("authorization", &authorization)],
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    run_becomes(&app, &id, |r| r["session"]["agent_session"] == "c-next").await;
    let left = common::db(&app)
        .presence("cursor", &first)
        .unwrap()
        .unwrap();
    assert_eq!(
        (left.state.as_str(), left.stop_reason.as_deref()),
        ("stopped", Some("cleared"))
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_prompt_with_another_id_does_not_move_a_claude_code_run() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let (_, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
    )
    .await;
    let id = started["run"]["id"].as_str().unwrap().to_string();
    let token = token(&folder).await;
    let own = common::db(&app).run(&id).unwrap().unwrap().process.unwrap();
    let (status, _) = report(&app, "s-other", json!({"event": "prompt"}), &own, &token).await;
    assert_eq!(status.as_u16() / 100, 4, "{status}");
    assert_eq!(
        common::db(&app)
            .run(&id)
            .unwrap()
            .unwrap()
            .agent_session
            .as_deref(),
        started["session"]["agent_session"].as_str()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_on_a_work_item_claims_it_for_the_new_session() {
    let app = linked_as(&["claude", "codex"]).await;
    let folder = folder(&app, "app");
    let (status, item) = call(
        &app,
        "POST",
        "/api/v1/items",
        Some(json!({"repo": "forgeplane/app", "title": "Fix the login"})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{item}");
    let key = item["key"].as_str().unwrap().to_string();
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "codex", "folder": folder, "task": "Fix the login", "item": key})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let session = started["session"]["id"].as_str().unwrap();
    let (_, shown) = call(&app, "GET", &format!("/api/v1/items/{key}"), None).await;
    assert_eq!(shown["status"], "in_progress", "{shown}");
    assert_eq!(shown["claim"]["agent"], "codex", "{shown}");
    assert_eq!(shown["claim"]["session"], session, "{shown}");

    // another start on it takes the claim over
    let (status, again) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder, "item": key})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{again}");
    let (_, shown) = call(&app, "GET", &format!("/api/v1/items/{key}"), None).await;
    assert_eq!(shown["claim"]["agent"], "claude-code", "{shown}");
    assert_eq!(shown["claim"]["session"], again["session"]["id"], "{shown}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_on_an_unknown_work_item_starts_nothing() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let (status, refused) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder, "item": "APP-99"})),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "{refused}");
    let (_, runs) = call(&app, "GET", "/api/v1/runs", None).await;
    assert_eq!(runs["runs"].as_array().unwrap().len(), 0, "{runs}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_on_an_item_on_hold_starts_and_says_why_it_did_not_claim_it() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let (_, item) = call(
        &app,
        "POST",
        "/api/v1/items",
        Some(json!({"repo": "forgeplane/app", "title": "Fix the login"})),
    )
    .await;
    let key = item["key"].as_str().unwrap().to_string();
    let (status, held) = call(
        &app,
        "PATCH",
        &format!("/api/v1/items/{key}"),
        Some(json!({"status": "on_hold"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{held}");
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder, "item": key})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    assert!(
        started["claim_refused"]
            .as_str()
            .is_some_and(|r| r.contains("on hold")),
        "{started}"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn archiving_a_session_stops_its_agent_and_keeps_it_archived() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let run = started["run"]["id"].as_str().unwrap().to_string();
    let session = started["session"]["id"].as_str().unwrap().to_string();
    token(&folder).await;

    let path = format!("/api/v1/sessions/claude-code/{session}/archive");
    let (status, _) = call(&app, "PUT", &path, None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let run = run_becomes(&app, &run, |r| r["state"] == "ended").await;
    assert_eq!(run["end_reason"], "stopped");

    // the agent's exit does not bring the session back
    let (_, shown) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{session}"),
        None,
    )
    .await;
    assert!(shown["session"]["archived_at"].is_string(), "{shown}");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_archives_and_unarchives_only_the_sessions_it_started() {
    let app = linked().await;
    let parent = parent_session(&app).await;
    let work = folder(&app, "app");
    let child = start_child(&app, &work, "api").await;
    let run = child["run"]["id"].as_str().unwrap();
    let child = child["session"]["id"].as_str().unwrap();
    // one the person started
    let body = json!({"agent": "claude-code", "folder": work});
    let (_, other) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    let other = other["session"]["id"].as_str().unwrap();

    // as the agent of `parent-1`, which it names by its own id
    let change = async |method: &str, id: &str| {
        let path = format!("/api/v1/sessions/claude-code/{id}/archive?by=claude-code/parent-1");
        call(&app, method, &path, None).await
    };
    let is_archived = async |id: &str| {
        let path = format!("/api/v1/sessions/claude-code/{id}");
        let (_, shown) = call(&app, "GET", &path, None).await;
        shown["session"]["archived_at"].is_string()
    };
    // neither the person's session nor its own
    for id in [other, parent.as_str()] {
        for method in ["PUT", "DELETE"] {
            let (status, refused) = change(method, id).await;
            assert_eq!(status, StatusCode::FORBIDDEN, "{method} {refused}");
        }
        assert!(!is_archived(id).await);
    }

    let (status, answer) = change("PUT", child).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{answer}");
    assert!(is_archived(child).await);
    let ended = run_becomes(&app, run, |r| r["state"] == "ended").await;
    assert_eq!(ended["end_reason"], "stopped");
    assert_eq!(ended["stopped_by"]["id"], parent.as_str(), "{ended}");

    let (status, answer) = change("DELETE", child).await;
    assert_eq!(status, StatusCode::NO_CONTENT, "{answer}");
    assert!(!is_archived(child).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn archiving_a_session_archives_and_stops_the_sessions_it_started_first() {
    let app = linked().await;
    let parent = parent_session(&app).await;
    let folder = folder(&app, "app");
    let start = async |parent: Option<&str>| {
        let mut body = json!({"agent": "claude-code", "folder": folder});
        if let Some(parent) = parent {
            body["parent"] = json!({"agent": "claude-code", "session": parent});
        }
        let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{started}");
        (
            started["run"]["id"].as_str().unwrap().to_string(),
            started["session"]["id"].as_str().unwrap().to_string(),
        )
    };
    let (child_run, child) = start(Some(&parent)).await;
    let (grandchild_run, grandchild) = start(Some(&child)).await;
    let (other_run, other) = start(None).await;

    let mut notices = app.state.events().subscribe();
    let archive = |id: &str| format!("/api/v1/sessions/claude-code/{id}/archive");
    let (status, _) = call(&app, "PUT", &archive(&parent), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let mut archived = Vec::new();
    while let Ok(notice) = notices.try_recv() {
        if notice.kind == "session_archived" {
            let session = notice.session.unwrap();
            archived.push(session["id"].as_str().unwrap().to_string());
        }
    }
    assert_eq!(archived, [grandchild, child.clone(), parent.clone()]);
    for run in [&child_run, &grandchild_run] {
        let run = run_becomes(&app, run, |r| r["state"] == "ended").await;
        assert_eq!(run["end_reason"], "stopped");
    }

    // a session it did not start stays, with its agent
    let is_archived = async |id: &str| {
        let path = format!("/api/v1/sessions/claude-code/{id}");
        let (_, shown) = call(&app, "GET", &path, None).await;
        shown["session"]["archived_at"].is_string()
    };
    assert!(!is_archived(&other).await);
    run_becomes(&app, &other_run, |r| r["state"] != "ended").await;

    // unarchiving brings back only the session itself
    let (status, _) = call(&app, "DELETE", &archive(&parent), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(!is_archived(&parent).await);
    assert!(is_archived(&child).await);
}

#[tokio::test(flavor = "multi_thread")]
async fn deleting_a_repository_stops_the_agents_of_its_sessions() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let run = started["run"]["id"].as_str().unwrap().to_string();
    let agent_session = started["session"]["agent_session"].as_str().unwrap();
    token(&folder).await;
    // the session works in a repository
    let (status, answer) = call(
        &app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{agent_session}/status"),
        Some(json!({"kind": "step", "text": "working", "origin": {"repo": "acme/app"}})),
    )
    .await;
    assert!(status.is_success(), "{answer}");

    let (status, deleted) = call(&app, "DELETE", "/api/v1/repos/acme%2Fapp", None).await;
    assert_eq!(status, StatusCode::OK, "{deleted}");
    assert_eq!(deleted["sessions"], 1, "{deleted}");
    let run = run_becomes(&app, &run, |r| r["state"] == "ended").await;
    assert_eq!(run["end_reason"], "stopped");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_history_sweep_keeps_a_session_whose_agent_runs() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let session = started["session"]["id"].as_str().unwrap().to_string();
    token(&folder).await;

    let later = chrono::Utc::now() + chrono::Duration::days(400);
    app.state.reviews().sweep_history_before(later).unwrap();
    let (status, shown) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{session}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{shown}");
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_every_run_stops_each_running_agent() {
    let app = linked().await;
    let mut runs = Vec::new();
    for name in ["api", "app"] {
        let folder = folder(&app, name);
        let (status, started) = call(
            &app,
            "POST",
            "/api/v1/runs",
            Some(json!({"agent": "claude-code", "folder": folder})),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED, "{started}");
        runs.push(started["run"]["id"].as_str().unwrap().to_string());
        token(&folder).await;
    }
    assert_eq!(app.state.runtime().live().unwrap().len(), 2);

    app.state.runtime().stop_all().await.unwrap();
    for run in &runs {
        let run = run_becomes(&app, run, |r| r["state"] == "ended").await;
        assert_eq!(run["end_reason"], "stopped");
    }
    assert_eq!(app.state.runtime().live().unwrap().len(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_folder_outside_a_checkout_is_never_offered_as_a_repositorys_folder() {
    let app = linked().await;
    let api = folder(&app, "api");
    std::fs::create_dir_all(format!("{api}/.git")).unwrap();
    std::fs::write(format!("{api}/.git/HEAD"), "ref: refs/heads/main\n").unwrap();
    let scratch = folder(&app, "scratch");
    let report = |session: &str, folder: &str| {
        let body = json!({"kind": "step", "text": "working",
                          "origin": {"repo": "acme/api", "folder": folder}});
        (
            format!("/api/v1/sessions/claude-code/{session}/status"),
            body,
        )
    };

    // a session in its checkout, then a command it runs from a scratch folder
    for folder in [&api, &scratch] {
        let (path, body) = report("s-1", folder);
        let (status, answer) = call(&app, "POST", &path, Some(body)).await;
        assert!(status.is_success(), "{answer}");
    }
    // a session whose only folder is the scratch folder
    let (path, body) = report("s-2", &scratch);
    let (status, answer) = call(&app, "POST", &path, Some(body)).await;
    assert!(status.is_success(), "{answer}");

    let (status, shown) = call(&app, "GET", "/api/v1/sessions/claude-code/s-1", None).await;
    assert_eq!(status, StatusCode::OK, "{shown}");
    assert_eq!(shown["session"]["folder"], api.as_str(), "{shown}");

    let (_, body) = call(&app, "GET", "/api/v1/folders/recent", None).await;
    let folders = body["folders"].as_array().unwrap();
    let repo_of = |name: &str| {
        folders
            .iter()
            .find(|f| f["folder"] == name)
            .map(|f| f["repo"].clone())
    };
    assert_eq!(repo_of(&api), Some(json!("acme/api")));
    assert_eq!(repo_of(&scratch), Some(Value::Null), "{body}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_whose_folder_moved_is_resumed_in_the_folder_the_person_chooses() {
    let app = linked().await;
    let old = folder(&app, "app");
    let session = stopped_session(&app, &old).await;
    let moved = app
        .dir
        .path()
        .join("app-moved")
        .to_string_lossy()
        .into_owned();
    std::fs::rename(&old, &moved).unwrap();
    let path = format!("/api/v1/sessions/claude-code/{session}/resume");

    let (status, refused) = call(&app, "POST", &path, Some(json!({}))).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    assert_eq!(refused["error"], "folder_missing");

    // a chosen folder must exist too
    let nowhere = app
        .dir
        .path()
        .join("nowhere")
        .to_string_lossy()
        .into_owned();
    let (status, refused) = call(&app, "POST", &path, Some(json!({"folder": nowhere}))).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    assert_eq!(refused["error"], "folder_missing");

    let (status, resumed) = call(&app, "POST", &path, Some(json!({"folder": moved}))).await;
    assert_eq!(status, StatusCode::CREATED, "{resumed}");
    assert_eq!(resumed["run"]["folder"], moved.as_str());
    let own = resumed["run"]["session"]["agent_session"].as_str().unwrap();
    assert_eq!(
        argv(&moved).await,
        format!("{}--resume\n{own}\n", files_flag(&app))
    );

    // the session is in its new folder from now on
    let (_, shown) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{session}"),
        None,
    )
    .await;
    assert_eq!(shown["session"]["folder"], moved.as_str(), "{shown}");
}

#[tokio::test(flavor = "multi_thread")]
async fn resuming_a_session_lost_with_its_host_stops_the_agent_left_running() {
    let app = linked().await;
    let here = folder(&app, "lost");
    let session = stopped_session(&app, &here).await;
    // the agent of a run whose host Pinrail lost goes on running: on
    // Windows ping, as sleep is Git's there
    #[cfg(unix)]
    let mut left = std::process::Command::new("sleep")
        .arg("60")
        .spawn()
        .unwrap();
    #[cfg(windows)]
    let mut left = std::process::Command::new("ping")
        .args(["-n", "60", "127.0.0.1"])
        .stdout(std::process::Stdio::null())
        .spawn()
        .unwrap();
    let pid = left.id();
    let started = pinrail_runtime::process::process(pid).unwrap().started;
    let db = common::db(&app);
    let now = chrono::Utc::now();
    db.insert_run(
        &pinrail_core::db::NewRun {
            id: "run_lost",
            host: "local",
            agent: "claude-code",
            kind: "resume",
            folder: &here,
            argv: &["claude".to_string()],
            task: None,
            args: &[],
            created_by: "app",
            token_digest: "d-lost",
            session: Some(&session),
            agent_session: None,
            checkout: None,
            parent: None,
        },
        now,
    )
    .unwrap();
    db.run_spawned(
        "run_lost",
        "local:t_lost",
        Some((pid as i64, started.clone())),
    )
    .unwrap();
    db.end_run("run_lost", "host_lost", None, None, now)
        .unwrap();
    let agent_session = db
        .session("claude-code", &session, now)
        .unwrap()
        .unwrap()
        .agent_session
        .unwrap();
    let (status, _) = call(
        &app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{agent_session}/reports"),
        Some(
            json!({"event": "prompt", "at": chrono::Utc::now().to_rfc3339(),
                    "process": {"pid": pid, "started": started},
                    "origin": {"folder": here}}),
        ),
    )
    .await;
    assert!(status.is_success(), "{status}");

    let (status, answer) = resume(&app, "claude-code", &session).await;
    assert_eq!(status, StatusCode::CREATED, "{answer}");
    let deadline = Instant::now() + Duration::from_secs(10);
    while left.try_wait().unwrap().is_none() {
        assert!(
            Instant::now() < deadline,
            "the agent left running still runs"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn resuming_a_session_lost_with_its_host_stops_an_agent_its_launcher_started() {
    let app = linked().await;
    let here = folder(&app, "lost-launched");
    let session = stopped_session(&app, &here).await;
    // the run's process is a launcher, as cmd running an npm shim is on
    // Windows, and the agent the session reported is its child
    // it prints the child's pid: on Windows PowerShell, as Git's sh would
    // print an MSYS one
    #[cfg(windows)]
    let mut launcher = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "$p = Start-Process ping -ArgumentList '-n','60','127.0.0.1' -PassThru -WindowStyle Hidden; $p.Id; $p.WaitForExit()",
        ])
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    #[cfg(unix)]
    let mut launcher = std::process::Command::new("sh")
        .args(["-c", "sleep 60 & echo $!; wait"])
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let launcher_pid = launcher.id();
    let launcher_started = pinrail_runtime::process::process(launcher_pid)
        .unwrap()
        .started;
    // the first line that is a number
    let pid: u32 =
        std::io::BufRead::lines(std::io::BufReader::new(launcher.stdout.take().unwrap()))
            .map_while(Result::ok)
            .find_map(|line| line.trim().parse().ok())
            .unwrap();
    let started = pinrail_runtime::process::process(pid).unwrap().started;
    let db = common::db(&app);
    let now = chrono::Utc::now();
    db.insert_run(
        &pinrail_core::db::NewRun {
            id: "run_lost",
            host: "local",
            agent: "claude-code",
            kind: "resume",
            folder: &here,
            argv: &["claude".to_string()],
            task: None,
            args: &[],
            created_by: "app",
            token_digest: "d-lost",
            session: Some(&session),
            agent_session: None,
            checkout: None,
            parent: None,
        },
        now,
    )
    .unwrap();
    db.run_spawned(
        "run_lost",
        "local:t_lost",
        Some((launcher_pid as i64, launcher_started.clone())),
    )
    .unwrap();
    db.end_run("run_lost", "host_lost", None, None, now)
        .unwrap();
    let agent_session = db
        .session("claude-code", &session, now)
        .unwrap()
        .unwrap()
        .agent_session
        .unwrap();
    let (status, _) = call(
        &app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{agent_session}/reports"),
        Some(
            json!({"event": "prompt", "at": chrono::Utc::now().to_rfc3339(),
                    "process": {"pid": pid, "started": started},
                    "origin": {"folder": here}}),
        ),
    )
    .await;
    assert!(status.is_success(), "{status}");

    let (status, answer) = resume(&app, "claude-code", &session).await;
    assert_eq!(status, StatusCode::CREATED, "{answer}");
    let deadline = Instant::now() + Duration::from_secs(10);
    while pinrail_runtime::process::process(pid).is_some_and(|p| p.started == started) {
        assert!(
            Instant::now() < deadline,
            "the agent left running still runs"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let _ = launcher.kill();
    let _ = launcher.wait();
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_starts_and_resumes_with_the_person_s_arguments() {
    let app = linked().await;
    app.state
        .settings()
        .change(&json!({"agents": {"args": {"claude-code": "--model opus --append-system-prompt \"Be brief\""}}}))
        .unwrap();
    let given = "--model\nopus\n--append-system-prompt\nBe brief\n";

    // a session that ran and stopped, started with them
    let here = folder(&app, "args");
    std::fs::write(std::path::Path::new(&here).join("exit"), "0").unwrap();
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": here})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let argv_started = argv(&here).await;
    assert!(argv_started.contains(given), "{argv_started}");
    run_becomes(&app, started["run"]["id"].as_str().unwrap(), |r| {
        r["state"] == "ended"
    })
    .await;
    std::fs::remove_file(std::path::Path::new(&here).join("exit")).unwrap();
    std::fs::remove_file(std::path::Path::new(&here).join("argv")).unwrap();

    // resumed with them
    let session = started["session"]["id"].as_str().unwrap();
    let (status, answer) = resume(&app, "claude-code", session).await;
    assert_eq!(status, StatusCode::CREATED, "{answer}");
    let resumed = argv(&here).await;
    assert!(resumed.contains("--resume\n"), "{resumed}");
    assert!(resumed.ends_with(given), "{resumed}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_while_the_host_cannot_be_reached_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let app = common::app_with(|config| {
        config.host_socket = Some((dir.path().join("no-host.sock"), "secret".into()));
    });
    runtime::watch(app.state.clone());
    let here = folder(&app, "offline");
    let (status, answer) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": here})),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{answer}");
    assert_eq!(answer["error"], "host_offline");
}

/// Saves `bytes` as `name` among the files of a session not started yet,
/// as the window sends a file attached in the new session box.
async fn stage(app: &App, draft: &str, name: &str, bytes: &[u8]) -> (StatusCode, Value) {
    use axum::body::Body;
    use http_body_util::BodyExt;
    use tower::ServiceExt;
    let request = axum::http::Request::builder()
        .method("PUT")
        .uri(format!(
            "/api/v1/staged-files/{draft}/{}",
            name.replace(' ', "%20")
        ))
        .header("host", "127.0.0.1:4747")
        .header("origin", "tauri://localhost")
        .header(
            "authorization",
            format!("Bearer {}", app.state.config().person_token),
        )
        .header("content-type", "application/octet-stream")
        .body(Body::from(bytes.to_vec()))
        .unwrap();
    let response = app.router.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    (
        status,
        serde_json::from_slice(&bytes).unwrap_or(Value::Null),
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn a_started_agent_reads_the_files_attached_to_its_first_task() {
    let app = linked().await;
    let work = folder(&app, "app");
    std::fs::write(format!("{work}/records"), "").unwrap();
    let (status, staged) = stage(&app, "d-1", "screen shot.png", b"png").await;
    assert_eq!(status, StatusCode::CREATED, "{staged}");
    assert_eq!(staged["name"], "screen-shot.png");
    // a file removed from the box before the start is not sent
    let (status, _) = stage(&app, "d-1", "left-out.txt", b"no").await;
    assert_eq!(status, StatusCode::CREATED);

    let body = json!({"agent": "claude-code", "folder": work, "task": "fix the login",
                      "files": {"draft": "d-1", "names": ["screen-shot.png"]}});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let session = started["session"]["id"].as_str().unwrap();
    let saved = app
        .dir
        .path()
        .join("sessions")
        .join("claude-code")
        .join(session)
        .join("files")
        .join("screen-shot.png");
    assert_eq!(std::fs::read(&saved).unwrap(), b"png");

    let path = saved.to_string_lossy().into_owned();
    let argv = first_task_in(&work, &path).await;
    assert!(argv.contains(&format!("fix the login\n\n{path}")), "{argv}");
    let id = started["run"]["id"].as_str().unwrap();
    let (_, run) = call(&app, "GET", &format!("/api/v1/runs/{id}"), None).await;
    assert_eq!(run["task"], format!("fix the login\n\n{path}"), "{run}");
    // nothing of the draft is left
    assert!(!app.dir.path().join("sessions/.staged/d-1").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_start_with_a_file_that_was_not_staged_starts_nothing() {
    let app = linked().await;
    let work = folder(&app, "app");
    let body = json!({"agent": "claude-code", "folder": work, "task": "fix the login",
                      "files": {"draft": "d-2", "names": ["gone.png"]}});
    let (status, answer) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{answer}");
    let (_, runs) = call(&app, "GET", "/api/v1/runs", None).await;
    assert_eq!(runs["runs"].as_array().unwrap().len(), 0, "{runs}");
}

/// The parent session, as an agent's hook reports it: by the agent's own id.
async fn parent_session(app: &App) -> String {
    let (code, _) = call(
        app,
        "POST",
        "/api/v1/sessions/claude-code/parent-1/reports",
        Some(json!({"event": "prompt", "prompt": "Delegate the fix",
                    "at": chrono::Utc::now().to_rfc3339()})),
    )
    .await;
    assert_eq!(code, StatusCode::NO_CONTENT);
    let id = common::sid(app, "claude-code", "parent-1");
    let (code, _) = call(
        app,
        "PATCH",
        &format!("/api/v1/sessions/claude-code/{id}"),
        Some(json!({"name": "Delegate the fix"})),
    )
    .await;
    assert_eq!(code, StatusCode::NO_CONTENT);
    common::sid(app, "claude-code", "parent-1")
}

#[tokio::test(flavor = "multi_thread")]
async fn the_sessions_a_session_started_list_those_below_them_when_asked() {
    let app = linked().await;
    let parent = parent_session(&app).await;
    let work = folder(&app, "app");
    let start = async |parent: &str| {
        let body = json!({"agent": "claude-code", "folder": work,
                          "parent": {"agent": "claude-code", "session": parent}});
        let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{started}");
        started["session"]["id"].as_str().unwrap().to_string()
    };
    let child = start(&parent).await;
    let grandchild = start(&child).await;
    let below = start(&grandchild).await;

    let listed = async |query: &str| {
        let path = format!("/api/v1/sessions?parent=claude-code/{parent}{query}");
        let (_, list) = call(&app, "GET", &path, None).await;
        let ids = list["sessions"].as_array().unwrap().iter();
        ids.map(|s| s["id"].as_str().unwrap().to_string())
            .collect::<std::collections::BTreeSet<_>>()
    };
    assert_eq!(listed("").await, [child.clone()].into());
    assert_eq!(
        listed("&nested=true").await,
        [child, grandchild, below].into()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_run_started_from_a_session_records_it_as_its_parent() {
    let app = linked().await;
    let parent = parent_session(&app).await;
    let folder = folder(&app, "app");
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder,
                    "parent": {"agent": "claude-code", "session": "parent-1"}})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    assert_eq!(
        started["run"]["parent"],
        json!({"agent": "claude-code", "id": parent})
    );
    let child = started["run"]["id"].as_str().unwrap().to_string();

    // another run, started by the person
    let (_, other) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
    )
    .await;
    assert_eq!(other["run"]["parent"], Value::Null);

    // the parent's runs, by the agent's id or by Pinrail's
    for named in ["claude-code/parent-1".to_string(), parent.clone()] {
        let (status, runs) = call(&app, "GET", &format!("/api/v1/runs?parent={named}"), None).await;
        assert_eq!(status, StatusCode::OK, "{runs}");
        let ids: Vec<&str> = runs["runs"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, [child.as_str()], "{named}");
        // listed with the name the parent is shown by
        assert_eq!(runs["runs"][0]["parent"]["name"], "Delegate the fix");
    }
    // the child session names its parent, in the list and on its own
    let child_session = started["session"]["id"].as_str().unwrap();
    let (_, sessions) = call(&app, "GET", "/api/v1/sessions?limit=50", None).await;
    let listed = sessions["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == child_session)
        .unwrap();
    assert_eq!(
        listed["parent"],
        json!({"agent": "claude-code", "id": parent})
    );
    let (_, thread) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{child_session}"),
        None,
    )
    .await;
    // with the name it is shown by
    assert_eq!(
        thread["session"]["parent"],
        json!({"agent": "claude-code", "id": parent, "name": "Delegate the fix"})
    );
    let (_, own) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{parent}"),
        None,
    )
    .await;
    assert_eq!(own["session"]["parent"], Value::Null);
    // the sessions it started list the child, and the child's none
    let mut lists = Vec::new();
    for of in [
        format!("claude-code/{parent}"),
        format!("claude-code/{child_session}"),
    ] {
        let (_, list) = call(&app, "GET", &format!("/api/v1/sessions?parent={of}"), None).await;
        let ids: Vec<String> = list["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_str().unwrap().to_string())
            .collect();
        lists.push(ids);
    }
    assert_eq!(lists, [vec![child_session.to_string()], vec![]]);

    let (_, none) = call(&app, "GET", "/api/v1/runs?parent=claude-code/nobody", None).await;
    assert_eq!(none["runs"], json!([]));

    // a parent Pinrail does not know is refused, and starts nothing
    let (status, refused) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder,
                    "parent": {"agent": "claude-code", "session": "nobody"}})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
    let (_, all) = call(&app, "GET", "/api/v1/runs", None).await;
    assert_eq!(all["runs"].as_array().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_first_task_typed_as_a_message_is_not_listed_as_sent() {
    let app = linked().await;
    parent_session(&app).await;
    let folder = folder(&app, "app");
    let me = json!({"agent": "claude-code", "session": "parent-1"});
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(
            json!({"agent": "claude-code", "folder": folder, "task": "Fix the login",
                    "parent": me}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let run = started["run"]["id"].as_str().unwrap();
    let child = started["session"]["id"].as_str().unwrap();
    // the first task, as Pinrail types it into an agent whose command
    // cannot carry it, as on Windows
    let (status, sent) = call(
        &app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{child}/messages"),
        Some(json!({"text": "Fix the login", "from": me,
                    "local_id": format!("first-task-{run}")})),
    )
    .await;
    assert!(status.is_success(), "{sent}");

    let (status, done) = call(
        &app,
        "GET",
        "/api/v1/sessions/claude-code/parent-1/delegated",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{done}");
    assert_eq!(done["runs"][0]["task"], "Fix the login", "{done}");
    assert_eq!(done["sent"], json!([]), "{done}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_lists_the_runs_it_started_the_messages_it_sent_and_who_stopped_them() {
    let app = linked().await;
    let parent = parent_session(&app).await;
    let folder = folder(&app, "app");
    let me = json!({"agent": "claude-code", "session": "parent-1"});
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(
            json!({"agent": "claude-code", "folder": folder, "task": "Fix the login",
                    "parent": me}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let run = started["run"]["id"].as_str().unwrap().to_string();
    let child = started["session"]["id"].as_str().unwrap().to_string();
    let (code, _) = call(
        &app,
        "PATCH",
        &format!("/api/v1/sessions/claude-code/{child}"),
        Some(json!({"name": "Fix the login"})),
    )
    .await;
    assert_eq!(code, StatusCode::NO_CONTENT);

    // a message from the parent's agent, and one from the person
    let (status, sent) = call(
        &app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{child}/messages"),
        Some(json!({"text": "Now say goodbye", "from": me})),
    )
    .await;
    assert!(status.is_success(), "{sent}");
    call(
        &app,
        "POST",
        &format!("/api/v1/sessions/claude-code/{child}/messages"),
        Some(json!({"text": "From the person"})),
    )
    .await;

    // the parent's agent stops it
    let (status, _) = call(
        &app,
        "POST",
        &format!("/api/v1/runs/{run}/stop"),
        Some(json!({"by": me})),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);

    for named in ["parent-1".to_string(), parent.clone()] {
        let (status, done) = call(
            &app,
            "GET",
            &format!("/api/v1/sessions/claude-code/{named}/delegated"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{done}");
        let runs = done["runs"].as_array().unwrap();
        assert_eq!(runs.len(), 1, "{done}");
        assert_eq!(runs[0]["id"], run.as_str());
        assert_eq!(runs[0]["session"]["name"], "Fix the login");
        assert_eq!(runs[0]["task"], "Fix the login");
        assert_eq!(
            runs[0]["stopped_by"],
            json!({"agent": "claude-code", "id": parent})
        );
        let texts: Vec<&str> = done["sent"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["message"]["text"].as_str().unwrap())
            .collect();
        assert_eq!(texts, ["Now say goodbye"]);
        assert_eq!(
            done["sent"][0]["to"],
            json!({"agent": "claude-code", "id": child, "name": "Fix the login"})
        );
    }

    // the child's own runs name the session that stopped it
    let (_, own) = call(&app, "GET", &format!("/api/v1/runs?session={child}"), None).await;
    assert_eq!(own["runs"][0]["stopped_by"]["name"], "Delegate the fix");

    // the child started nothing and sent nothing
    let (_, none) = call(
        &app,
        "GET",
        &format!("/api/v1/sessions/claude-code/{child}/delegated"),
        None,
    )
    .await;
    assert_eq!(none, json!({"runs": [], "sent": []}));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_sessions_list_can_show_only_those_whose_agent_runs() {
    let app = linked().await;
    let folder = folder(&app, "app");
    let stopped = stopped_session(&app, &folder).await;
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let running = started["session"]["id"].as_str().unwrap().to_string();
    // a session Pinrail did not start
    let (status, _) = call(
        &app,
        "POST",
        "/api/v1/sessions/claude-code/s-1/status",
        Some(json!({"kind": "step", "text": "working"})),
    )
    .await;
    assert!(status.is_success());

    let ids = |list: &Value| -> Vec<String> {
        list["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s["id"].as_str().unwrap().to_string())
            .collect()
    };
    let (_, all) = call(&app, "GET", "/api/v1/sessions?limit=50", None).await;
    assert_eq!(ids(&all).len(), 3, "{all}");
    assert!(ids(&all).contains(&stopped));
    let (status, list) = call(&app, "GET", "/api/v1/sessions?running=true", None).await;
    assert_eq!(status, StatusCode::OK, "{list}");
    assert_eq!(ids(&list), [running]);
    assert_eq!(list["total"], 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_parent_names_the_session_it_started_by_its_handle() {
    let app = linked().await;
    let parent = parent_session(&app).await;
    let folder = folder(&app, "app");
    let start = |handle: &str| {
        json!({"agent": "claude-code", "folder": folder, "handle": handle,
               "parent": {"agent": "claude-code", "session": "parent-1"}})
    };
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(start("tests"))).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    assert_eq!(started["handle"], "tests");
    let run = started["run"]["id"].as_str().unwrap().to_string();
    let session = started["session"]["id"].as_str().unwrap().to_string();

    // by the parent's own id for its agent, or by Pinrail's
    for of in ["parent-1", parent.as_str()] {
        let (status, found) = call(
            &app,
            "GET",
            &format!("/api/v1/sessions/claude-code/{of}/handles/tests"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{found}");
        assert_eq!(
            found,
            json!({"agent": "claude-code", "id": session, "handle": "tests", "run": run,
                   "relation": "child"})
        );
    }
    let (status, _) = call(
        &app,
        "GET",
        "/api/v1/sessions/claude-code/parent-1/handles/lint",
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // renaming the session leaves its handle
    let (status, _) = call(
        &app,
        "PATCH",
        &format!("/api/v1/sessions/claude-code/{session}"),
        Some(json!({"name": "Run the tests"})),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    // taken while its session runs
    let (status, refused) = call(&app, "POST", "/api/v1/runs", Some(start("tests"))).await;
    assert_eq!(status, StatusCode::CONFLICT, "{refused}");
    assert!(
        refused["message"].as_str().unwrap().contains("tests"),
        "{refused}"
    );
    // only lowercase letters, digits, - and _, and not an id's prefix
    for bad in [
        "Tests",
        "run tests",
        "-tests",
        "run_tests",
        "ses_1",
        "parent",
        "",
    ] {
        let (status, refused) = call(&app, "POST", "/api/v1/runs", Some(start(bad))).await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{bad}: {refused}");
    }
    // a handle needs the session that starts the agent
    let (status, refused) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(json!({"agent": "claude-code", "folder": folder, "handle": "lint"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");

    // free again once its session has stopped, and then names the new one
    token(&folder).await;
    let (status, _) = call(&app, "POST", &format!("/api/v1/runs/{run}/stop"), None).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    run_becomes(&app, &run, |r| r["state"] == "ended").await;
    let (status, again) = call(&app, "POST", "/api/v1/runs", Some(start("tests"))).await;
    assert_eq!(status, StatusCode::CREATED, "{again}");
    let (_, found) = call(
        &app,
        "GET",
        "/api/v1/sessions/claude-code/parent-1/handles/tests",
        None,
    )
    .await;
    assert_eq!(found["id"], again["session"]["id"]);
    assert_eq!(found["run"], again["run"]["id"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_says_how_its_latest_run_ended() {
    let app = linked().await;
    let work = folder(&app, "app");
    let session = async |id: &str| {
        let path = format!("/api/v1/sessions/claude-code/{id}");
        call(&app, "GET", &path, None).await.1["session"].clone()
    };
    let start = async || {
        let body = json!({"agent": "claude-code", "folder": work});
        let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{started}");
        started
    };
    let running = start().await;
    let id = running["session"]["id"].as_str().unwrap();
    assert_eq!(session(id).await["run_end"], Value::Null);

    std::fs::write(format!("{work}/exit"), "3").unwrap();
    let exited = start().await;
    let run = exited["run"]["id"].as_str().unwrap();
    run_becomes(&app, run, |run| run["state"] == "ended").await;
    let end = session(exited["session"]["id"].as_str().unwrap()).await["run_end"].clone();
    assert_eq!(
        end,
        json!({"reason": "exited", "exit_code": 3, "exit_signal": null})
    );
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_run_whose_agent_was_killed_names_the_signal() {
    let app = linked().await;
    let work = folder(&app, "app");
    let body = json!({"agent": "claude-code", "folder": work});
    let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let run = started["run"]["id"].as_str().unwrap();
    let (pid, _) = common::db(&app).run(run).unwrap().unwrap().process.unwrap();
    let killed = std::process::Command::new("kill")
        .args(["-KILL", &pid.to_string()])
        .status()
        .unwrap();
    assert!(killed.success());
    let ended = run_becomes(&app, run, |run| run["state"] == "ended").await;
    assert_eq!(ended["end_reason"], "exited");
    assert_eq!(ended["exit_code"], Value::Null);
    assert_eq!(ended["exit_signal"], "KILL");
}

/// Starts an agent from the session `parent-1`, with the handle `handle`.
async fn start_child(app: &App, folder: &str, handle: &str) -> Value {
    let (status, started) = call(
        app,
        "POST",
        "/api/v1/runs",
        Some(
            json!({"agent": "claude-code", "folder": folder, "handle": handle,
                    "parent": {"agent": "claude-code", "session": "parent-1"}}),
        ),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    started
}

/// Sends a status of the session `id`.
async fn say(app: &App, id: &str, kind: &str, text: &str) {
    let path = format!("/api/v1/sessions/claude-code/{id}/status");
    let (status, answer) = call(
        app,
        "POST",
        &path,
        Some(json!({"kind": kind, "text": text})),
    )
    .await;
    assert!(status.is_success(), "{answer}");
}

/// The news that the session `parent-1` waits for, without telling the core
/// that it was shown.
async fn news(app: &App, sessions: Option<&str>, timeout: u64) -> (StatusCode, Value) {
    let named = sessions.map_or(String::new(), |s| format!("&sessions=claude-code/{s}"));
    let path = format!("/api/v1/sessions/claude-code/parent-1/news/wait?timeout={timeout}{named}");
    call(app, "GET", &path, None).await
}

/// Tells the core that the news in `found` was shown.
async fn told(app: &App, found: &Value) {
    let sessions: Vec<Value> = found["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| json!({"id": s["session"]["id"], "event": s["event"]}))
        .collect();
    let path = "/api/v1/sessions/claude-code/parent-1/news/told";
    let (status, _) = call(app, "POST", path, Some(json!({"sessions": sessions}))).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}

/// The news of the first session in `found`, without their times.
fn pieces(found: &Value) -> Vec<Value> {
    let mut news = found["sessions"][0]["news"].as_array().unwrap().clone();
    for piece in &mut news {
        let piece = piece.as_object_mut().unwrap();
        piece.remove("at");
        piece.remove("event");
    }
    news
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_gets_each_piece_of_news_of_the_agents_it_started_once() {
    let app = linked().await;
    parent_session(&app).await;
    let work = folder(&app, "app");
    let api = start_child(&app, &work, "api").await;
    let id = api["session"]["id"].as_str().unwrap().to_string();
    // the agent names itself by its own id
    let api = api["session"]["agent_session"]
        .as_str()
        .unwrap()
        .to_string();
    assert_eq!(news(&app, None, 0).await.0, StatusCode::NO_CONTENT);

    // the agent goes straight on to its next stage while nobody waits
    say(&app, &api, "start", "Fix the login").await;
    say(&app, &api, "step", "Running the tests").await;
    say(&app, &api, "start", "Add the docs").await;
    say(&app, &api, "note", "Changed login.rs").await;
    let (status, found) = news(&app, None, 5).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(found["sessions"][0]["handle"], "api");
    assert_eq!(found["sessions"][0]["session"]["id"], id.as_str());
    let first = [
        json!({"kind": "stage", "stage": "Fix the login", "done": false, "text": "Running the tests"}),
        json!({"kind": "note", "text": "Changed login.rs"}),
    ];
    assert_eq!(pieces(&found), first);
    // a wait that was stopped before it showed the news loses none
    assert_eq!(pieces(&news(&app, None, 5).await.1), first);
    told(&app, &found).await;
    assert_eq!(news(&app, None, 0).await.0, StatusCode::NO_CONTENT);

    // news of an agent started while the call waits ends it
    let ((status, found), _) = tokio::join!(news(&app, None, 15), async {
        let web = start_child(&app, &work, "web").await;
        let web = web["session"]["agent_session"].as_str().unwrap();
        say(&app, web, "done", "Built it").await;
    });
    assert_eq!(status, StatusCode::OK);
    assert_eq!(found["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(found["sessions"][0]["handle"], "web");
    assert_eq!(
        pieces(&found),
        [json!({"kind": "stage", "stage": null, "done": true, "text": "Built it"})]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_that_exits_is_news_and_then_there_is_nothing_to_wait_for() {
    let app = linked().await;
    parent_session(&app).await;
    let work = folder(&app, "app");
    std::fs::write(format!("{work}/exit"), "3").unwrap();
    start_child(&app, &work, "api").await;
    let (status, found) = news(&app, None, 15).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        pieces(&found),
        [json!({"kind": "ended", "reason": "exited", "exit_code": 3, "exit_signal": null})]
    );
    told(&app, &found).await;
    // answers at once rather than wait for agents that have all stopped
    let (status, found) = news(&app, None, 15).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(found["sessions"], json!([]));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_session_it_did_not_start_gives_its_news_from_the_first_wait_on() {
    let app = linked().await;
    parent_session(&app).await;
    let path = "/api/v1/sessions/claude-code/other-1/status";
    let status = |kind: &str, text: &str| Some(json!({"kind": kind, "text": text}));
    call(&app, "POST", path, status("start", "Old work")).await;
    call(&app, "POST", path, status("done", "Finished long ago")).await;
    let other = common::sid(&app, "claude-code", "other-1");
    assert_eq!(news(&app, Some(&other), 0).await.0, StatusCode::NO_CONTENT);
    call(&app, "POST", path, status("note", "Port 4000")).await;
    let (_, found) = news(&app, Some(&other), 5).await;
    assert_eq!(
        pieces(&found),
        [json!({"kind": "note", "text": "Port 4000"})]
    );
    assert_eq!(found["sessions"][0]["handle"], Value::Null);
}

#[tokio::test(flavor = "multi_thread")]
async fn what_waits_for_the_person_and_a_finished_turn_are_news() {
    let app = linked().await;
    parent_session(&app).await;
    let report = async |event: &str, at: &str, extra: Value| {
        let mut body = json!({"event": event, "at": at});
        body.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let path = "/api/v1/sessions/claude-code/other-1/reports";
        let (status, answer) = call(&app, "POST", path, Some(body)).await;
        assert!(status.is_success(), "{event}: {answer}");
    };
    report("prompt", "2026-12-01T10:00:00Z", json!({})).await;
    let path = "/api/v1/sessions/claude-code/other-1/status";
    call(&app, "POST", path, Some(json!({"text": "Working"}))).await;
    let other = common::sid(&app, "claude-code", "other-1");
    assert_eq!(news(&app, Some(&other), 0).await.0, StatusCode::NO_CONTENT);

    let ask = async |title: &str| {
        let body = json!({"kind": "question", "title": title, "requested_by": "claude-code", "session": "other-1",
                          "payload": {"questions": [{"id": "q", "question": title, "answer": "text"}]}});
        let (status, asked) = call(&app, "POST", "/api/v1/reviews", Some(body)).await;
        assert!(status.is_success(), "{asked}");
        asked["id"].as_str().unwrap().to_string()
    };
    // one that no longer waits is not news
    let gone = ask("Which name?").await;
    let path = format!("/api/v1/reviews/{gone}/withdraw");
    assert!(
        call(&app, "POST", &path, Some(json!({})))
            .await
            .0
            .is_success()
    );
    let open = ask("Which port?").await;
    report(
        "needs_input",
        "2026-12-01T10:00:05Z",
        json!({"wait": "permission"}),
    )
    .await;
    let (_, found) = news(&app, Some(&other), 5).await;
    let waiting = pieces(&found);
    assert_eq!(waiting.len(), 2, "{found}");
    assert_eq!(waiting[0]["review"]["id"], open.as_str());
    assert_eq!(waiting[1]["wait"]["kind"], "permission");
    told(&app, &found).await;

    report("turn_ended", "2026-12-01T10:00:09Z", json!({"end": "done"})).await;
    let (_, found) = news(&app, Some(&other), 5).await;
    assert_eq!(pieces(&found), [json!({"kind": "turn", "end": "done"})]);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_reviews_of_the_sessions_a_session_started_are_listed_alone() {
    let app = linked().await;
    parent_session(&app).await;
    let work = folder(&app, "app");
    let child = start_child(&app, &work, "api").await;
    let child = child["session"]["agent_session"].as_str().unwrap();
    let ask = async |session: &str, title: &str| {
        // all of one repository, which does not tell them apart
        let body = json!({"kind": "question", "title": title, "requested_by": "claude-code",
                          "session": session, "origin": {"repo": "acme/app"},
                          "payload": {"questions": [{"id": "q", "question": title, "answer": "text"}]}});
        let (status, asked) = call(&app, "POST", "/api/v1/reviews", Some(body)).await;
        assert!(status.is_success(), "{asked}");
    };
    ask(child, "Which port?").await;
    ask("parent-1", "Which plan?").await;
    ask("unrelated-1", "Which name?").await;

    let titles = async |of: &str| -> Vec<String> {
        let path = format!("/api/v1/reviews?status=pending&children_of={of}");
        let (status, body) = call(&app, "GET", &path, None).await;
        assert_eq!(status, StatusCode::OK, "{body}");
        let reviews = body["reviews"].as_array().unwrap();
        assert_eq!(body["total"], reviews.len(), "{body}");
        reviews
            .iter()
            .map(|r| r["title"].as_str().unwrap().to_string())
            .collect()
    };
    assert_eq!(titles("claude-code/parent-1").await, ["Which port?"]);
    // a session that started none, and one Pinrail does not know
    assert!(titles("claude-code/unrelated-1").await.is_empty());
    assert!(titles("claude-code/nobody").await.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn the_sessions_a_session_started_are_listed_with_their_latest_run_and_where_they_stand() {
    let app = linked().await;
    parent_session(&app).await;
    let work = folder(&app, "app");
    let api = start_child(&app, &work, "api").await;
    let own = api["session"]["agent_session"].as_str().unwrap();
    say(&app, own, "start", "Fix the login").await;
    say(&app, own, "step", "Running the tests").await;
    // one the person started is not listed
    let body = json!({"agent": "claude-code", "folder": work});
    call(&app, "POST", "/api/v1/runs", Some(body)).await;

    let list = async |more: &str| {
        let path = format!("/api/v1/runs?children_of=claude-code/parent-1{more}");
        call(&app, "GET", &path, None).await.1["runs"].clone()
    };
    let runs = list("").await;
    assert_eq!(runs.as_array().unwrap().len(), 1, "{runs}");
    assert_eq!(runs[0]["id"], api["run"]["id"]);
    assert_eq!(runs[0]["handle"], "api");
    assert_eq!(runs[0]["session"]["id"], api["session"]["id"]);
    assert_eq!(runs[0]["session"]["title"], "Fix the login");
    assert_eq!(runs[0]["session"]["status"]["text"], "Running the tests");
    assert_eq!(runs[0]["session"]["attention"], "unknown");

    // stopped, then resumed: its latest run stands for it
    let first = api["run"]["id"].as_str().unwrap();
    call(
        &app,
        "POST",
        &format!("/api/v1/runs/{first}/stop"),
        Some(json!({})),
    )
    .await;
    run_becomes(&app, first, |run| run["state"] == "ended").await;
    assert_eq!(list("&state=live").await, json!([]));
    let id = api["session"]["id"].as_str().unwrap();
    let path = format!("/api/v1/sessions/claude-code/{id}/resume");
    let (status, resumed) = call(&app, "POST", &path, Some(json!({}))).await;
    assert!(status.is_success(), "{resumed}");
    for more in ["", "&state=live"] {
        let runs = list(more).await;
        assert_eq!(runs.as_array().unwrap().len(), 1, "{runs}");
        assert_eq!(runs[0]["id"], resumed["run"]["id"]);
    }
    assert_eq!(list("&all=true").await.as_array().unwrap().len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn agents_with_the_same_parent_name_each_other_and_their_parent() {
    let app = linked().await;
    let parent = parent_session(&app).await;
    let work = folder(&app, "app");
    let start = async |by: &str, handle: &str, private: bool| {
        let body = json!({"agent": "claude-code", "folder": work, "handle": handle,
                          "handle_private": private,
                          "parent": {"agent": "claude-code", "session": by}});
        let (status, started) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{started}");
        started["session"]["id"].as_str().unwrap().to_string()
    };
    let named = async |by: &str, handle: &str| {
        let path = format!("/api/v1/sessions/claude-code/{by}/handles/{handle}");
        let (status, found) = call(&app, "GET", &path, None).await;
        (status == StatusCode::OK).then(|| {
            let text = |key: &str| found[key].as_str().unwrap().to_string();
            (text("id"), text("relation"))
        })
    };
    let is = |id: &str, relation: &str| Some((id.to_string(), relation.to_string()));
    let api = start("parent-1", "api", false).await;
    let web = start("parent-1", "web", false).await;
    let audit = start("parent-1", "audit", true).await;

    assert_eq!(named(&api, "web").await, is(&web, "sibling"));
    assert_eq!(named(&web, "api").await, is(&api, "sibling"));
    assert_eq!(named(&api, "parent").await, is(&parent, "parent"));
    assert_eq!(named("parent-1", "parent").await, None);
    assert_eq!(named(&api, "api").await, None);
    // a private handle is the parent's alone
    assert_eq!(named(&api, "audit").await, None);
    assert_eq!(named("parent-1", "audit").await, is(&audit, "child"));

    // its own child wins over a sibling, whose handles stay in the family
    let own = start(&api, "web", false).await;
    assert_eq!(named(&api, "web").await, is(&own, "child"));
    assert_eq!(named("parent-1", "web").await, is(&web, "child"));
    assert_eq!(named(&own, "api").await, None);
    assert_eq!(named(&own, "parent").await, is(&api, "parent"));
}

/// What the session's next status hands over, by the agent's own id.
async fn next_status(app: &App, id: &str) -> Value {
    let path = format!("/api/v1/sessions/claude-code/{id}/status");
    let (status, answer) = call(app, "POST", &path, Some(json!({"text": "Working"}))).await;
    assert!(status.is_success(), "{answer}");
    answer
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_goes_to_a_session_and_every_agent_running_under_it() {
    let app = linked().await;
    let parent = parent_session(&app).await;
    let work = folder(&app, "app");
    let id = |started: &Value| started["session"]["id"].as_str().unwrap().to_string();
    let api = start_child(&app, &work, "api").await;
    let done = start_child(&app, &work, "done").await;
    // one that a child started, without a handle
    let body = json!({"agent": "claude-code", "folder": work,
                      "parent": {"agent": "claude-code", "session": id(&api)}});
    let (_, deep) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    let run = done["run"]["id"].as_str().unwrap();
    call(
        &app,
        "POST",
        &format!("/api/v1/runs/{run}/stop"),
        Some(json!({"force": true})),
    )
    .await;
    run_becomes(&app, run, |run| run["state"] == "ended").await;

    let path = format!("/api/v1/sessions/claude-code/{parent}/under");
    let (_, under) = call(&app, "GET", &path, None).await;
    let ids = |list: &Value| {
        let list = list.as_array().unwrap().iter();
        list.map(|s| s["id"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids(&under["sessions"]), [id(&api), id(&deep)]);
    assert_eq!(under["sessions"][0]["handle"], "api");
    assert_eq!(under["sessions"][1]["handle"], Value::Null);

    let send = async || {
        let path = format!("/api/v1/sessions/claude-code/{parent}/messages");
        let body = json!({"text": "Finish and pause", "under": true, "local_id": "m-1"});
        let (status, sent) = call(&app, "POST", &path, Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{sent}");
        sent
    };
    let sent = send().await;
    assert_eq!(ids(&sent["copies"]), [id(&api), id(&deep)]);
    // sent again after a lost answer, it is the same message
    let again = send().await;
    assert_eq!(again["id"], sent["id"]);
    assert_eq!(
        again["copies"][0]["message"]["id"],
        sent["copies"][0]["message"]["id"]
    );

    // the parent reads who else got it, and is not told of the copies
    let status = next_status(&app, "parent-1").await;
    assert_eq!(status["messages"][0]["text"], "Finish and pause");
    assert_eq!(
        ids(&status["messages"][0]["also_to"]),
        [id(&api), id(&deep)]
    );
    assert_eq!(status["child_messages"], Value::Null);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_parent_is_told_once_what_the_person_wrote_to_its_agents() {
    let app = linked().await;
    parent_session(&app).await;
    let work = folder(&app, "app");
    let api = start_child(&app, &work, "api").await;
    let id = api["session"]["id"].as_str().unwrap();
    let path = format!("/api/v1/sessions/claude-code/{id}/messages");
    // its own message is not news to it
    let from = json!({"agent": "claude-code", "session": "parent-1"});
    call(
        &app,
        "POST",
        &path,
        Some(json!({"text": "Add a test", "from": from})),
    )
    .await;
    call(
        &app,
        "POST",
        &path,
        Some(json!({"text": "Pause after this"})),
    )
    .await;

    // told again until it says that it printed it
    let mut told = Value::Null;
    for _ in 0..2 {
        told = next_status(&app, "parent-1").await["child_messages"].clone();
        assert_eq!(told.as_array().unwrap().len(), 1, "{told}");
        assert_eq!(told[0]["text"], "Pause after this");
        assert_eq!(told[0]["session"]["handle"], "api");
    }
    let ack = "/api/v1/sessions/claude-code/parent-1/messages/ack";
    let body = json!({"ids": [], "child_ids": [told[0]["id"]]});
    let (status, _) = call(&app, "POST", ack, Some(body)).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(
        next_status(&app, "parent-1").await["child_messages"],
        Value::Null
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_agent_that_sent_a_message_reads_its_state_and_withdraws_it() {
    let app = linked().await;
    let parent = parent_session(&app).await;
    let work = folder(&app, "app");
    let child = start_child(&app, &work, "api").await;
    let child = child["session"]["id"].as_str().unwrap().to_string();
    let send = async |text: &str, from: bool| {
        let mut body = json!({"text": text});
        if from {
            body["from"] = json!({"agent": "claude-code", "session": parent});
        }
        let path = format!("/api/v1/sessions/claude-code/{child}/messages");
        let (status, sent) = call(&app, "POST", &path, Some(body)).await;
        assert_eq!(status, StatusCode::CREATED, "{sent}");
        sent["id"].as_i64().unwrap()
    };
    let read = async |id: i64| call(&app, "GET", &format!("/api/v1/messages/{id}"), None).await;
    let withdraw = async |id: i64| {
        let body = json!({"from": {"agent": "claude-code", "session": parent}});
        let path = format!("/api/v1/messages/{id}/withdraw");
        call(&app, "POST", &path, Some(body)).await
    };

    let own = send("Use port 4000", true).await;
    let (status, waiting) = read(own).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(waiting["state"], "queued");
    assert_eq!(waiting["session"]["id"], child.as_str());
    assert_eq!(waiting["session"]["handle"], "api");

    let (status, taken) = withdraw(own).await;
    assert_eq!(status, StatusCode::OK, "{taken}");
    assert_eq!(taken["state"], "withdrawn");
    assert_eq!(taken["text"], "Use port 4000");
    assert!(taken["withdrawn_at"].is_string(), "{taken}");
    assert_eq!(read(own).await.1, taken);
    // withdrawn again, it stays as it is
    assert_eq!(withdraw(own).await, (StatusCode::OK, taken));

    // the number of a withdrawn message is not given to another one
    let persons = send("From the person", false).await;
    assert!(persons > own, "{persons} after {own}");
    // an agent takes back only what it sent
    assert_eq!(withdraw(persons).await.0, StatusCode::CONFLICT);
    assert_eq!(read(persons).await.1["state"], "queued");
    assert_eq!(read(9999).await.0, StatusCode::NOT_FOUND);
}

/// A folder with a git checkout in it.
fn folder_of_checkout(app: &App) -> String {
    let checkout = folder(app, "checkout");
    let made = std::process::Command::new("git")
        .args(["init", "-q", &checkout])
        .status();
    assert!(made.unwrap().success());
    checkout
}

/// Empties the folder of a chat, once its agent wrote its last file there.
/// The folder itself stays, since Windows deletes none that a program runs in.
async fn empty(folder: &std::path::Path) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !folder.join("on_path").exists() {
        assert!(Instant::now() < deadline, "the agent is still writing");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    for entry in std::fs::read_dir(folder).unwrap() {
        std::fs::remove_file(entry.unwrap().path()).unwrap();
    }
}

/// Starts a chat, and returns its run and its path in the API.
async fn start_chat(app: &App) -> (Value, String) {
    let body = json!({"agent": "claude-code", "chat": true});
    let (status, started) = call(app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::CREATED, "{started}");
    let session = started["session"]["id"].as_str().unwrap();
    let path = format!("/api/v1/sessions/claude-code/{session}");
    (started["run"].clone(), path)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_has_a_folder_of_its_own_and_no_repository() {
    let app = linked().await;
    let (run, path) = start_chat(&app).await;
    let folder = run["folder"].as_str().unwrap();
    let chats = app.state.config().data_dir.join("chats");
    assert_eq!(std::path::Path::new(folder).parent(), Some(&*chats));
    token(folder).await;

    // whatever repository its agent names, by its own id for the session
    let (_, thread) = call(&app, "GET", &path, None).await;
    let own = thread["session"]["agent_session"].as_str().unwrap();
    let by_agent = format!("/api/v1/sessions/claude-code/{own}/status");
    // and the checkout it runs a command from
    let checkout = folder_of_checkout(&app);
    let origin = json!({"repo": "made/up", "ref": "main", "folder": checkout});
    let status = json!({"text": "Working", "origin": origin});
    let (code, answer) = call(&app, "POST", &by_agent, Some(status)).await;
    assert!(code.is_success(), "{answer}");
    let review = json!({
        "plugin": "list", "title": "Names", "origin": origin,
        "requested_by": "claude-code", "session": own,
        "payload": {"groups": [{"title": "g", "items": [{"id": 1, "title": "x"}]}]}
    });
    let (code, review) = call(&app, "POST", "/api/v1/reviews", Some(review)).await;
    assert_eq!(code, StatusCode::CREATED, "{review}");
    assert_eq!(review["origin"]["repo"], Value::Null, "{review}");
    let (_, thread) = call(&app, "GET", &path, None).await;
    let shown = &thread["session"];
    assert_eq!(shown["kind"], "chat");
    assert_eq!(shown["repo"], Value::Null);
    assert_eq!(shown["folder"], folder);

    // its folder is offered for no other session, and what is in it stays
    let (_, recent) = call(&app, "GET", "/api/v1/folders/recent", None).await;
    assert_eq!(recent["folders"], json!([]));
    app.state.session_files().sweep().unwrap();
    assert!(std::path::Path::new(folder).is_dir());
    let id = run["id"].as_str().unwrap();
    call(&app, "POST", &format!("/api/v1/runs/{id}/stop"), None).await;
    run_becomes(&app, id, |r| r["state"] == "ended").await;
    let (code, answer) = call(&app, "DELETE", &path, None).await;
    assert!(code.is_success(), "{answer}");
    assert!(std::path::Path::new(folder).join("argv").exists());
    // once it is empty, it goes
    std::fs::remove_dir_all(folder).unwrap();
    std::fs::create_dir(folder).unwrap();
    app.state.session_files().sweep().unwrap();
    assert!(!std::path::Path::new(folder).exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_resumed_in_a_chosen_folder_is_a_session_of_its_repository() {
    let app = linked().await;
    let (run, path) = start_chat(&app).await;
    let own = std::path::PathBuf::from(run["folder"].as_str().unwrap());
    token(own.to_str().unwrap()).await;
    let stop = async || {
        let (_, runs) = call(&app, "GET", "/api/v1/runs?state=live", None).await;
        for run in runs["runs"].as_array().unwrap() {
            let id = run["id"].as_str().unwrap();
            call(&app, "POST", &format!("/api/v1/runs/{id}/stop"), None).await;
            run_becomes(&app, id, |r| r["state"] == "ended").await;
        }
    };
    let resumed = async |body: Value| {
        let (_, thread) = call(&app, "GET", &path, None).await;
        stop().await;
        let (code, answer) = call(&app, "POST", &format!("{path}/resume"), Some(body)).await;
        assert!(code.is_success(), "{answer} {thread}");
        call(&app, "GET", &path, None).await.1["session"].clone()
    };
    // in its own folder, made again if it is gone
    stop().await;
    std::fs::remove_dir_all(&own).unwrap();
    let session = resumed(json!({})).await;
    assert_eq!(session["kind"], "chat");
    assert!(own.is_dir());

    let chosen = folder(&app, "notes");
    let session = resumed(json!({"folder": chosen})).await;
    assert_eq!(session["kind"], "session");
    assert_eq!(session["folder"], chosen);
}

/// The chat's agent sends a status from `origin`, by its own id for the
/// session. Answers the session as it is then.
async fn says(app: &App, path: &str, origin: Value) -> Value {
    let (_, thread) = call(app, "GET", path, None).await;
    let own = thread["session"]["agent_session"].as_str().unwrap();
    let by_agent = format!("/api/v1/sessions/claude-code/{own}/status");
    let status = json!({"text": "Working", "origin": origin});
    let (code, answer) = call(app, "POST", &by_agent, Some(status)).await;
    assert!(code.is_success(), "{answer}");
    call(app, "GET", path, None).await.1["session"].clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_moves_to_a_repository_while_its_agent_runs() {
    let app = linked().await;
    let (run, path) = start_chat(&app).await;
    let own = run["folder"].as_str().unwrap();
    token(own).await;
    let checkout = folder_of_checkout(&app);
    // what its agent reports leaves it where it is
    let session = says(
        &app,
        &path,
        json!({"repo": "acme/api", "ref": "main", "folder": checkout}),
    )
    .await;
    assert_eq!(session["kind"], "chat");
    let id = session["id"].as_str().unwrap().to_string();
    let filed = |repo: Option<&str>| {
        let conn = rusqlite::Connection::open(app.state.config().db_path());
        let found: Option<String> = conn
            .unwrap()
            .query_row(
                "SELECT (SELECT name FROM repos WHERE id = n.repo_id) FROM notifications n
                 WHERE session_id = ?1",
                [&id],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(found.as_deref(), repo);
    };
    common::db(&app)
        .add_status(
            "claude-code",
            &id,
            "A note",
            pinrail_core::db::StatusKind::Note,
            &Default::default(),
            &[],
        )
        .unwrap()
        .unwrap();
    filed(None);

    let to = format!("{path}/repository");
    for refused in [
        json!({}),
        json!({"folder": null}),
        json!({"folder": folder(&app, "notes")}),
    ] {
        let (code, answer) = call(&app, "PUT", &to, Some(refused)).await;
        assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{answer}");
    }
    let (code, answer) = call(&app, "PUT", &to, Some(json!({"folder": checkout}))).await;
    assert_eq!(code, StatusCode::NO_CONTENT, "{answer}");
    let (_, thread) = call(&app, "GET", &path, None).await;
    let session = &thread["session"];
    assert_eq!(session["kind"], "session");
    assert_eq!(session["repo"], "checkout");
    assert_eq!(session["folder"], checkout);
    filed(Some("checkout"));
    let id = run["id"].as_str().unwrap();
    let (_, now) = call(&app, "GET", &format!("/api/v1/runs/{id}"), None).await;
    assert_ne!(now["state"], "ended", "{now}");

    // it stays there while its agent still runs in the chat's folder
    let session = says(&app, &path, json!({"folder": own})).await;
    assert_eq!(session["folder"], checkout);
    assert_eq!(session["repo"], "checkout");
    // and it moves only once
    let (code, _) = call(&app, "PUT", &to, Some(json!({"folder": checkout}))).await;
    assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_cleared_goes_on_as_a_chat_in_the_same_folder() {
    let app = linked().await;
    let (run, path) = start_chat(&app).await;
    let own = run["folder"].as_str().unwrap();
    let token = token(own).await;
    let id = run["id"].as_str().unwrap();
    let process = common::db(&app).run(id).unwrap().unwrap().process.unwrap();
    let cleared = json!({"event": "started", "source": "clear"});
    let (status, _) = report(&app, "s-2", cleared, &process, &token).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let run = run_becomes(&app, id, |r| r["session"]["agent_session"] == "s-2").await;
    let next = format!(
        "/api/v1/sessions/claude-code/{}",
        run["session"]["id"].as_str().unwrap()
    );
    let (_, thread) = call(&app, "GET", &next, None).await;
    assert_eq!(thread["session"]["kind"], "chat");
    assert_eq!(thread["session"]["folder"], own);

    // the first session takes neither the folder nor, once empty, its place
    empty(std::path::Path::new(own)).await;
    let (code, answer) = call(&app, "DELETE", &path, None).await;
    assert!(code.is_success(), "{answer}");
    app.state.session_files().sweep().unwrap();
    assert!(std::path::Path::new(own).is_dir());

    // and a repository in it is still in the chat's own folder
    let clone = std::path::Path::new(own).join("api");
    let made = std::process::Command::new("git")
        .args(["init", "-q", clone.to_str().unwrap()])
        .status();
    assert!(made.unwrap().success());
    let to = format!("{next}/repository");
    let (code, refused) = call(&app, "PUT", &to, Some(json!({"folder": clone}))).await;
    assert_eq!(code, StatusCode::UNPROCESSABLE_ENTITY, "{refused}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_does_not_move_into_its_own_folder() {
    let app = linked().await;
    let (run, path) = start_chat(&app).await;
    let own = std::path::PathBuf::from(run["folder"].as_str().unwrap());
    token(own.to_str().unwrap()).await;
    let clone = own.join("api");
    let made = std::process::Command::new("git")
        .args(["init", "-q", clone.to_str().unwrap()])
        .status();
    assert!(made.unwrap().success());

    let to = json!({"folder": clone});
    for (method, action) in [("PUT", "repository"), ("POST", "resume")] {
        let at = format!("{path}/{action}");
        let (code, refused) = call(&app, method, &at, Some(to.clone())).await;
        assert!(code.is_client_error(), "{action}: {refused}");
        assert!(refused.to_string().contains("own data folder"), "{refused}");
    }
    let (_, thread) = call(&app, "GET", &path, None).await;
    assert_eq!(thread["session"]["kind"], "chat");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_chat_takes_no_folder() {
    let app = linked().await;
    let body = json!({"agent": "claude-code", "chat": true, "folder": folder(&app, "app")});
    let (status, refused) = call(&app, "POST", "/api/v1/runs", Some(body)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{refused}");
}
