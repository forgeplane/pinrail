//! The person's own terminals through the API: opening, listing and
//! closing one, the notice of a change, and who may reach them.

use crate::common;

use std::time::{Duration, Instant};

use pinrail_core::events::SHELLS_CHANGED;
use pinrail_core::runtime;
use serde_json::{Value, json};

use common::{App, call, call_as};

/// A program that runs for 10 minutes, unless it is stopped.
#[cfg(unix)]
const WAITS: &[&str] = &["sleep", "600"];
#[cfg(windows)]
const WAITS: &[&str] = &["ping", "-n", "600", "127.0.0.1"];

/// A core linked to a host, whose shells have a home folder of the test's.
async fn linked(dir: &tempfile::TempDir) -> App {
    let registration = common::host(dir.path());
    let home = dir.path().join("home");
    std::fs::create_dir_all(&home).unwrap();
    let app = common::app_with(|config| {
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
        for name in ["HOME", "ZDOTDIR"] {
            config
                .run_env
                .insert(name.into(), home.to_string_lossy().into_owned());
        }
    });
    runtime::watch(app.state.clone());
    let deadline = Instant::now() + Duration::from_secs(10);
    while app.state.runtime().status()["state"] != "ready" {
        assert!(Instant::now() < deadline, "the host did not connect");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    app
}

async fn open(app: &App, folder: &str) -> Value {
    let body = json!({"folder": folder, "repo": "acme/api", "cols": 90, "rows": 12});
    let (status, shell) = call(app, "POST", "/api/v1/shells", Some(body)).await;
    assert_eq!(status, 201, "{shell}");
    shell
}

/// The shells once `done` holds for them.
async fn shells_become(app: &App, done: impl Fn(&[Value]) -> bool) -> Vec<Value> {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let (status, body) = call(app, "GET", "/api/v1/shells", None).await;
        assert_eq!(status, 200, "{body}");
        let shells = body["shells"].as_array().unwrap().clone();
        if done(&shells) {
            return shells;
        }
        assert!(Instant::now() < deadline, "{shells:?}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_is_opened_listed_and_closed() {
    let dir = tempfile::tempdir().unwrap();
    let app = linked(&dir).await;
    let folder = dir.path().to_string_lossy().into_owned();
    let mut notices = app.state.events().subscribe();
    let shell = open(&app, &folder).await;
    let terminal = shell["terminal"].as_str().unwrap();
    assert!(terminal.starts_with("local:"), "{shell}");

    // another terminal of the host is no shell
    let host = app.state.runtime().host().unwrap();
    let other = host
        .call(
            "terminal.spawn",
            json!({"argv": WAITS, "cwd": folder, "cols": 80, "rows": 24}),
        )
        .await
        .unwrap();
    let shells = shells_become(&app, |s| s.len() == 1).await;
    assert_eq!(shells[0]["terminal"], terminal);
    assert_eq!(shells[0]["folder"], folder);
    assert_eq!(shells[0]["repo"], "acme/api");
    let other = format!("local:{}", other["terminal"].as_str().unwrap());
    let (status, _) = call(&app, "DELETE", &format!("/api/v1/shells/{other}"), None).await;
    assert_eq!(status, 404);

    let path = format!("/api/v1/shells/{terminal}");
    let (status, body) = call(&app, "DELETE", &path, None).await;
    assert_eq!(status, 204, "{body}");
    shells_become(&app, <[Value]>::is_empty).await;

    // it opened, and it ended
    for _ in 0..2 {
        let next = async {
            loop {
                if notices.recv().await.unwrap().kind == SHELLS_CHANGED {
                    return;
                }
            }
        };
        tokio::time::timeout(Duration::from_secs(10), next)
            .await
            .expect("no notice of the change");
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_shell_is_busy_while_it_runs_a_program() {
    let dir = tempfile::tempdir().unwrap();
    let app = linked(&dir).await;
    let shell = open(&app, &dir.path().to_string_lossy()).await;
    let idle = |s: &[Value]| s[0]["busy"] == false && s[0]["program"]["name"].is_string();
    shells_become(&app, idle).await;
    let id = shell["terminal"]
        .as_str()
        .unwrap()
        .split_once(':')
        .unwrap()
        .1;
    let host = app.state.runtime().host().unwrap();
    host.call(
        "terminal.submit",
        json!({"terminal": id, "text": "sleep 600", "bracketed": false, "anyway": true}),
    )
    .await
    .unwrap();
    let running = json!(["sleep", "600"]);
    let shells = shells_become(&app, |s| s[0]["program"]["args"] == running).await;
    assert_eq!(shells[0]["busy"], true);
}

#[tokio::test(flavor = "multi_thread")]
async fn closing_every_shell_leaves_the_other_terminals() {
    let dir = tempfile::tempdir().unwrap();
    let app = linked(&dir).await;
    let folder = dir.path().to_string_lossy().into_owned();
    open(&app, &folder).await;
    open(&app, &folder).await;
    let host = app.state.runtime().host().unwrap();
    let other = host
        .call(
            "terminal.spawn",
            json!({"argv": WAITS, "cwd": folder, "cols": 80, "rows": 24}),
        )
        .await
        .unwrap();
    shells_become(&app, |s| s.len() == 2).await;
    app.state.runtime().close_shells().await.unwrap();
    shells_become(&app, <[Value]>::is_empty).await;
    let listed = host.call("terminal.list", json!({})).await.unwrap();
    let kept = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["terminal"] == other["terminal"])
        .unwrap();
    assert!(kept.get("ended_at").is_none(), "{kept}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_shell_opens_in_the_home_folder_and_not_in_a_missing_one() {
    let dir = tempfile::tempdir().unwrap();
    let app = linked(&dir).await;
    let (status, shell) = call(&app, "POST", "/api/v1/shells", Some(json!({}))).await;
    assert_eq!(status, 201, "{shell}");
    let folder = shell["folder"].as_str().unwrap();
    assert!(std::path::Path::new(folder).is_dir(), "{shell}");

    let missing = dir.path().join("gone");
    let body = json!({ "folder": missing });
    let (status, refused) = call(&app, "POST", "/api/v1/shells", Some(body)).await;
    assert_eq!(status, 422, "{refused}");
    assert_eq!(refused["error"], "folder_missing");
}

#[tokio::test(flavor = "multi_thread")]
async fn only_the_person_reaches_a_shell() {
    const CHROME: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
    let dir = tempfile::tempdir().unwrap();
    let app = linked(&dir).await;
    let shell = open(&app, &dir.path().to_string_lossy()).await;
    let terminal = shell["terminal"].as_str().unwrap();
    let close = format!("/api/v1/shells/{terminal}");
    let tickets = format!("/api/v1/terminals/{terminal}/tickets");
    let token =
        crate::attach::pair_extension(&app, CHROME, &["sessions:read", "terminals:attach"]).await;
    let bearer = format!("Bearer {token}");
    let browser = [("origin", CHROME), ("authorization", bearer.as_str())];
    for (method, path) in [
        ("GET", "/api/v1/shells"),
        ("POST", "/api/v1/shells"),
        ("DELETE", close.as_str()),
        ("POST", tickets.as_str()),
    ] {
        let body = (path == "/api/v1/shells" && method == "POST").then(|| json!({}));
        let (status, refused) = call_as(&app, method, path, body.clone(), &[]).await;
        assert_eq!(status, 401, "{method} {path}: {refused}");
        let (status, refused) = call_as(&app, method, path, body, &browser).await;
        assert!(
            status == 401 || status == 403,
            "{method} {path}: {status} {refused}"
        );
    }
    // the person's window attaches to it as to any terminal
    let (status, _) = call(&app, "POST", &tickets, None).await;
    assert_eq!(status, 201);
}
