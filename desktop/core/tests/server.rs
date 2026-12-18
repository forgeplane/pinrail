//! Agents on a real server over SSH: Pinrail is installed from the archive
//! there, the core links to its host through `ssh`, and an agent starts,
//! takes input and stops there, and goes on running while the link drops
//! and comes back.
//!
//! The server is the container of `scripts/test-server.sh`, which CI starts
//! on Linux. The test reads it from `PINRAIL_TEST_SERVER`, the key that logs
//! in from `PINRAIL_TEST_SERVER_KEY` and the archives from
//! `PINRAIL_HOST_ARCHIVES`, and is skipped without them.

#![cfg(unix)]

use crate::common;
use crate::remote::{Read, kill, output_until, read, text};

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use futures_util::SinkExt;
use pinrail_core::runtime;
use serde_json::{Value, json};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;

use common::{App, call};

/// The test server, its key and the archives, when they are given.
fn test_server() -> Option<(String, PathBuf, PathBuf)> {
    let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty());
    match (
        var("PINRAIL_TEST_SERVER"),
        var("PINRAIL_TEST_SERVER_KEY"),
        var("PINRAIL_HOST_ARCHIVES"),
    ) {
        (Some(server), Some(key), Some(archives)) => Some((
            server.to_string_lossy().into_owned(),
            key.into(),
            archives.into(),
        )),
        _ => {
            assert!(
                std::env::var_os("CI").is_none() || !cfg!(target_os = "linux"),
                "CI must start the test server on Linux: sh scripts/test-server.sh start"
            );
            eprintln!("skipped: no test server; see scripts/test-server.sh");
            None
        }
    }
}

/// An `ssh` that logs in with `key` and trusts the test server's host key,
/// in `dir`.
fn ssh_with_key(dir: &Path, key: &Path) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let ssh = dir.join("ssh");
    std::fs::write(
        &ssh,
        format!(
            "#!/bin/sh\nexec ssh -F /dev/null -i '{}' -o IdentitiesOnly=yes \
             -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
             -o LogLevel=ERROR \"$@\"\n",
            key.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o755)).unwrap();
    ssh
}

/// Runs `command` on the server, and returns what it printed.
fn on_server(ssh: &Path, server: &str, command: &str) -> String {
    let out = std::process::Command::new(ssh)
        .args(["-o", "BatchMode=yes", "--", server, command])
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "{command}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).into_owned()
}

/// Waits until `check` holds, or fails with `what`.
async fn until(what: &str, seconds: u64, mut check: impl AsyncFnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(seconds);
    while !check().await {
        assert!(Instant::now() < deadline, "{what}");
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

async fn run(app: &App, id: &str) -> Value {
    call(app, "GET", &format!("/api/v1/runs/{id}"), None)
        .await
        .1
}

fn link_ready(app: &App, host: &str) -> Option<String> {
    match app.state.runtime().link(host)?.state() {
        pinrail_host::link::HostState::Ready { instance } => Some(instance),
        _ => None,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn an_agent_runs_on_a_real_server_through_ssh() {
    let Some((server, key, archives)) = test_server() else {
        return;
    };
    let dir = tempfile::tempdir().unwrap();
    let ssh = ssh_with_key(dir.path(), &key);
    let registration = common::host(&dir.path().join("local"));
    let program = ssh.clone();
    let app = common::app_with(move |config| {
        config.ssh_program = program;
        config.host_archives = Some(archives);
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
    });
    runtime::watch(app.state.clone());

    // the server is added, logged in with the key, and gets Pinrail
    let (status, added) = call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": server})),
    )
    .await;
    assert_eq!(status, 201, "{added}");
    let host = added["id"].as_str().unwrap().to_string();
    let (_, checked) = call(&app, "POST", &format!("/api/v1/hosts/{host}/check"), None).await;
    assert_eq!(checked["link"]["state"], "logged_in", "{checked}");
    assert_eq!(checked["link"]["probe"]["system"], "Linux", "{checked}");
    if checked["link"]["install"] != "current" {
        let (status, installed) =
            call(&app, "POST", &format!("/api/v1/hosts/{host}/install"), None).await;
        assert_eq!(status, 200, "{installed}");
        assert_eq!(installed["link"]["install"], "current", "{installed}");
    }
    until("the server's host did not link", 60, async || {
        link_ready(&app, &host).is_some()
    })
    .await;
    let instance = link_ready(&app, &host).unwrap();

    // the stand-in agent starts in a folder there, and takes input
    let folder = on_server(
        &ssh,
        &server,
        "d=$(mktemp -d) && touch \"$d/listen\" && echo \"$d\"",
    );
    let folder = folder.trim();
    let (status, started) = call(
        &app,
        "POST",
        "/api/v1/runs",
        Some(
            json!({"host": host, "agent": "claude-code", "folder": folder,
                    "cols": 80, "rows": 24}),
        ),
    )
    .await;
    assert_eq!(status, 201, "{started}");
    let id = started["run"]["id"].as_str().unwrap().to_string();
    let terminal = run(&app, &id).await["terminal"]
        .as_str()
        .unwrap()
        .to_string();
    let token_file = format!("{folder}/token");
    until("the agent did not start", 30, async || {
        on_server(
            &ssh,
            &server,
            &format!("cat {token_file} 2>/dev/null || true"),
        )
        .len()
            > 10
    })
    .await;
    let (status, output) = call(
        &app,
        "GET",
        &format!("/api/v1/runs/{id}/output?lines=5"),
        None,
    )
    .await;
    assert_eq!(status, 200, "{output}");
    assert!(
        output["text"]
            .as_str()
            .unwrap()
            .contains("stand-in agent starting"),
        "{output}"
    );

    // the server's pinrail command finds the forwarder in server.json,
    // and a status and a hook of the run reach the core
    let session = started["run"]["session"]["agent_session"]
        .as_str()
        .unwrap()
        .to_string();
    let pinrail = format!(
        "cd {folder} && export CLAUDECODE=1 CLAUDE_CODE_SESSION_ID={session} \
         PINRAIL_RUN_TOKEN=$(cat token) && ~/.local/bin/pinrail"
    );
    let said = on_server(
        &ssh,
        &server,
        &format!("{pinrail} status --start Checkingoverssh"),
    );
    assert!(said.contains("Current stage: Checkingoverssh"), "{said}");
    on_server(
        &ssh,
        &server,
        &format!(
            "echo '{{\"session_id\":\"{session}\",\"prompt\":\"Promptfromtheserver\"}}' \
             | ({pinrail} hook claude-code prompt)"
        ),
    );
    let pinrail_session = started["run"]["session"]["id"]
        .as_str()
        .unwrap()
        .to_string();
    until("the hook's report did not arrive", 15, async || {
        call(
            &app,
            "GET",
            &format!("/api/v1/sessions/claude-code/{pinrail_session}"),
            None,
        )
        .await
        .1
        .to_string()
        .contains("Promptfromtheserver")
    })
    .await;

    // the link drops: it comes back to the same host, where the agent runs on
    let link = std::process::Command::new("pgrep")
        .args([
            "-P",
            &std::process::id().to_string(),
            "-f",
            "connect --start",
        ])
        .output()
        .unwrap();
    let pid: u32 = String::from_utf8_lossy(&link.stdout)
        .lines()
        .next()
        .expect("the link's ssh")
        .trim()
        .parse()
        .unwrap();
    kill(pid);
    until("the link did not drop", 10, async || {
        link_ready(&app, &host).is_none()
    })
    .await;
    until("the link did not come back", 60, async || {
        link_ready(&app, &host).is_some()
    })
    .await;
    assert_eq!(link_ready(&app, &host).unwrap(), instance);
    assert_eq!(run(&app, &id).await["state"], "running");

    // a window attaches through the link that came back, and types
    let (status, ticket) = call(
        &app,
        "POST",
        &format!("/api/v1/terminals/{terminal}/tickets"),
        None,
    )
    .await;
    assert_eq!(status, 201, "{ticket}");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let router = app.router.clone();
    tokio::spawn(async move { axum::serve(listener, router).await });
    let url = format!(
        "ws://127.0.0.1:{port}/api/v1/terminals/{terminal}/attach?ticket={}&cols=80&rows=24&history=100",
        ticket["ticket"].as_str().unwrap()
    );
    let mut request = url.into_client_request().unwrap();
    request
        .headers_mut()
        .insert("origin", "tauri://localhost".parse().unwrap());
    let mut socket = tokio_tungstenite::connect_async(request).await.unwrap().0;
    text(&mut socket, "hello").await;
    let begin = text(&mut socket, "snapshot_begin").await;
    loop {
        if let Read::Text(value) = read(&mut socket, "the snapshot's end").await
            && value["t"] == "snapshot_end"
        {
            break;
        }
    }
    socket
        .send(Message::Binary(b"\x10over ssh\r".to_vec().into()))
        .await
        .unwrap();
    output_until(&mut socket, begin["cut"].as_u64().unwrap(), "over ssh").await;
    let heard = format!("{folder}/heard");
    until("the agent heard nothing", 15, async || {
        on_server(&ssh, &server, &format!("cat {heard} 2>/dev/null || true")).contains("over ssh")
    })
    .await;

    // and it stops
    let (status, _) = call(&app, "POST", &format!("/api/v1/runs/{id}/stop"), None).await;
    assert!(status.is_success(), "{status}");
    until("the run did not end", 20, async || {
        run(&app, &id).await["state"] == "ended"
    })
    .await;
    let ended: Value = run(&app, &id).await;
    assert_eq!(ended["end_reason"], "stopped", "{ended}");
}
