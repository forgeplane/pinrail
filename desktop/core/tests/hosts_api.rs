//! The hosts routes of Settings › Hosts: the person lists the hosts, adds
//! a server reached with SSH, renames and removes one, and picks from the
//! hosts of their SSH config.

use crate::common;

#[cfg(unix)]
use std::time::Duration;

use axum::http::StatusCode;
use serde_json::json;

use common::{call, call_as};

#[tokio::test]
async fn the_person_adds_renames_and_removes_a_server() {
    let app = common::app_with(|_| {});
    let (status, listed) = call(&app, "GET", "/api/v1/hosts", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(listed["hosts"].as_array().unwrap().len(), 1);
    assert_eq!(listed["hosts"][0]["id"], "local");
    assert_eq!(listed["hosts"][0]["name"], "This computer");

    let (status, added) = call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "deploy@box.example.com:2222"})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{added}");
    assert_eq!(added["name"], "box");
    assert_eq!(added["kind"], "ssh");
    assert_eq!(added["target"], "ssh://deploy@box.example.com:2222");
    assert_eq!(added["link"]["state"], "checking");
    let id = added["id"].as_str().unwrap();

    let (status, renamed) = call(
        &app,
        "PATCH",
        &format!("/api/v1/hosts/{id}"),
        Some(json!({"name": "build"})),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{renamed}");
    assert_eq!(renamed["name"], "build");
    let (_, shown) = call(&app, "GET", &format!("/api/v1/hosts/{id}"), None).await;
    assert_eq!(shown["name"], "build");

    let path = format!("/api/v1/hosts/{id}");
    let (_, changed) = call(&app, "PATCH", &path, Some(json!({"icon": "cloud"}))).await;
    assert_eq!(
        (&changed["icon"], &changed["name"]),
        (&json!("cloud"), &json!("build"))
    );
    let (_, changed) = call(&app, "PATCH", &path, Some(json!({"icon": null}))).await;
    assert_eq!(changed["icon"], json!(null), "{changed}");
    let (status, _) = call(&app, "PATCH", &path, Some(json!({"icon": "Not an icon"}))).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    let (status, _) = call(&app, "DELETE", &format!("/api/v1/hosts/{id}"), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, listed) = call(&app, "GET", "/api/v1/hosts", None).await;
    assert_eq!(listed["hosts"].as_array().unwrap().len(), 1);
    let (status, _) = call(&app, "GET", &format!("/api/v1/hosts/{id}"), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn a_bad_destination_or_a_taken_name_is_refused_with_its_reason() {
    let app = common::app_with(|_| {});
    let (status, error) = call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "-oProxyCommand=sh"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{error}");
    call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "p@box"})),
    )
    .await;
    let (status, error) = call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "p@other", "name": "Box"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(
        error.to_string().contains("Another host is called Box"),
        "{error}"
    );
    let (status, _) = call(
        &app,
        "PATCH",
        "/api/v1/hosts/local",
        Some(json!({"name": "mac"})),
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let (status, _) = call(&app, "DELETE", "/api/v1/hosts/local", None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn the_ssh_config_lists_its_hosts_and_marks_those_added() {
    let home = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(home.path().join(".ssh")).unwrap();
    std::fs::write(
        home.path().join(".ssh/config"),
        "Host box\n  HostName 10.0.0.7\n  User root\nHost lab\nHost *\n  User p\n",
    )
    .unwrap();
    let ssh_home = home.path().to_path_buf();
    let app = common::app_with(move |config| config.ssh_home = Some(ssh_home));
    call(
        &app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": "box"})),
    )
    .await;
    let (status, config) = call(&app, "GET", "/api/v1/hosts/ssh-config", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        config["hosts"],
        json!([
            {"alias": "box", "hostname": "10.0.0.7", "user": "root", "port": null, "added": true},
            {"alias": "lab", "hostname": null, "user": null, "port": null, "added": false},
        ])
    );
}

#[tokio::test]
async fn only_the_person_reads_and_changes_the_hosts() {
    let app = common::app_with(|_| {});
    for (method, path) in [
        ("GET", "/api/v1/hosts"),
        ("POST", "/api/v1/hosts"),
        ("GET", "/api/v1/hosts/ssh-config"),
        ("POST", "/api/v1/hosts/pairings"),
        ("GET", "/api/v1/hosts/pairings/hp_1"),
        ("DELETE", "/api/v1/hosts/pairings/hp_1"),
        ("PUT", "/api/v1/hosts/skill"),
        ("GET", "/api/v1/hosts/local"),
        ("PATCH", "/api/v1/hosts/h_1"),
        ("DELETE", "/api/v1/hosts/local"),
        ("POST", "/api/v1/hosts/h_1/check"),
        ("POST", "/api/v1/hosts/h_1/login"),
        ("DELETE", "/api/v1/hosts/h_1/login"),
        ("POST", "/api/v1/hosts/h_1/install"),
        ("DELETE", "/api/v1/hosts/h_1/install"),
        ("GET", "/api/v1/hosts/h_1/agents"),
        ("GET", "/api/v1/hosts/h_1/folders"),
        ("PUT", "/api/v1/hosts/h_1/agents/claude-code"),
        ("DELETE", "/api/v1/hosts/h_1/agents/claude-code"),
        ("GET", "/api/v1/hosts/h_1/devices"),
        ("GET", "/api/v1/hosts/h_1/direct"),
        ("PUT", "/api/v1/hosts/h_1/direct"),
        ("DELETE", "/api/v1/hosts/h_1/direct"),
        ("DELETE", "/api/v1/hosts/h_1/devices/abcd"),
        // the folders of a server, which an agent elsewhere must not read
        ("GET", "/api/v1/folders/recent?host=h_1"),
    ] {
        let (status, _) = call_as(&app, method, path, Some(json!({"target": "p@box"})), &[]).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {path}");
    }
}

/// A stand-in `ssh` in `dir`: a target with `key` logs in, one with `pw`
/// needs a password until a login with `-M` has run, and any other is
/// unreachable. A target with `lag` answers each call a second late. It
/// records each call's arguments in `calls`.
///
/// On Unix only, as are the tests that use it: Windows' `ssh` refuses the
/// options of the shared connection, so the app cannot reach a server over
/// SSH there yet.
#[cfg(unix)]
fn stand_in_ssh(dir: &std::path::Path) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let script = dir.join("ssh");
    let state = dir.join("state");
    let tools = state.join("home/tools");
    std::fs::create_dir_all(&tools).unwrap();
    std::fs::write(tools.join("claude"), "#!/bin/sh\n").unwrap();
    std::fs::set_permissions(tools.join("claude"), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(
        state.join("home/.profile"),
        format!("PATH=\"{}:$PATH\"\n", tools.display()),
    )
    .unwrap();
    std::fs::write(
        &script,
        format!(
            r#"#!/bin/sh
state='{state}'
echo "$*" >> "$state/calls"
for last; do :; done
target=$(echo "$*" | sed 's/.* -- \([^ ]*\).*/\1/')
case "$target" in *lag*) sleep 1 ;; esac
case "$1" in
  -M) echo "$SSH_AUTH_SOCK" > "$state/ssh_agent"
      echo "p@pw's password: "
      # a login that waits for its answer
      case "$target" in *slow*) exec sleep 30 ;; esac
      touch "$state/$target"; exit 0 ;;
  -O) exit 0 ;;
esac
case "$last" in
  true) ;;
  # a probe: its command runs here, in a home whose profile puts a
  # stand-in claude on the PATH
  *) export HOME="$state/home" SHELL=/bin/sh; cd "$HOME"; exec sh -c "$last" ;;
esac
case "$target" in
  *key*) exit 0 ;;
  *pw*) [ -e "$state/$target" ] && exit 0
        echo "$target: Permission denied (publickey,password)." >&2; exit 255 ;;
  *) echo "ssh: connect to host $target port 22: Connection refused" >&2; exit 255 ;;
esac
"#,
            state = state.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    script
}

#[cfg(unix)]
async fn add(app: &common::App, target: &str) -> String {
    let (status, added) = call(
        app,
        "POST",
        "/api/v1/hosts",
        Some(json!({"target": target})),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "{added}");
    added["id"].as_str().unwrap().to_string()
}

#[cfg(unix)]
#[tokio::test]
async fn a_check_logs_in_with_a_key_and_says_when_a_login_is_needed() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    let app = common::app_with(move |config| config.ssh_program = ssh);
    let key = add(&app, "p@key-box").await;
    let pw = add(&app, "p@pw-box").await;
    let down = add(&app, "p@down-box").await;

    let (_, listed) = call(&app, "GET", "/api/v1/hosts", None).await;
    assert_eq!(listed["hosts"][1]["link"]["state"], "checking");

    let (status, host) = call(&app, "POST", &format!("/api/v1/hosts/{key}/check"), None).await;
    assert_eq!(status, StatusCode::OK, "{host}");
    assert_eq!(host["link"]["state"], "logged_in");

    let (_, host) = call(&app, "POST", &format!("/api/v1/hosts/{pw}/check"), None).await;
    assert_eq!(host["link"]["state"], "login_needed");
    assert_eq!(
        host["link"]["message"],
        "p@pw-box: Permission denied (publickey,password)."
    );
    // a failed login is not tried again for 2 minutes
    let wait = host["link"]["next_try_in"].as_u64().unwrap();
    assert!((110..=120).contains(&wait), "{wait}");

    let (_, host) = call(&app, "POST", &format!("/api/v1/hosts/{down}/check"), None).await;
    assert_eq!(host["link"]["state"], "unreachable");

    // every check goes through the shared connection, and never prompts
    let calls = std::fs::read_to_string(dir.path().join("state/calls")).unwrap();
    let checks: Vec<&str> = calls.lines().filter(|l| l.ends_with(" true")).collect();
    assert_eq!(checks.len(), 3, "{calls}");
    for line in checks {
        assert!(line.contains("BatchMode=yes"), "{line}");
        assert!(line.contains("ControlMaster=auto"), "{line}");
        assert!(line.contains("ControlPersist=yes"), "{line}");
    }
    let (status, _) = call(&app, "POST", "/api/v1/hosts/local/check", None).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_login_in_a_terminal_logs_the_server_in_once_it_exits() {
    use std::time::Instant;
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    let registration = common::host(dir.path());
    let app = common::app_with(move |config| {
        config.ssh_program = ssh;
        config.session_env = [("SSH_AUTH_SOCK".into(), "/session/agent".into())].into();
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
    });
    pinrail_core::runtime::watch(app.state.clone());
    let deadline = Instant::now() + Duration::from_secs(10);
    while app.state.runtime().status()["state"] != "ready" {
        assert!(Instant::now() < deadline, "the host did not connect");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let pw = add(&app, "p@pw-box").await;
    let (_, host) = call(&app, "POST", &format!("/api/v1/hosts/{pw}/check"), None).await;
    assert_eq!(host["link"]["state"], "login_needed");

    let (status, login) = call(&app, "POST", &format!("/api/v1/hosts/{pw}/login"), None).await;
    assert_eq!(status, StatusCode::CREATED, "{login}");
    assert!(
        login["terminal"].as_str().unwrap().starts_with("local:t_"),
        "{login}"
    );

    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let (_, host) = call(&app, "GET", &format!("/api/v1/hosts/{pw}"), None).await;
        if host["link"]["state"] == "logged_in" {
            break;
        }
        assert!(Instant::now() < deadline, "{host}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // `ssh` can use the keys that the person's SSH agent holds
    let agent = std::fs::read_to_string(dir.path().join("state/ssh_agent")).unwrap();
    assert_eq!(agent.trim(), "/session/agent");
    let calls = std::fs::read_to_string(dir.path().join("state/calls")).unwrap();
    let login = calls.lines().find(|l| l.starts_with("-M")).unwrap();
    assert!(!login.contains("BatchMode"), "{login}");
    assert!(login.ends_with("-- p@pw-box true"), "{login}");
}

#[cfg(unix)]
#[tokio::test]
async fn removing_a_server_closes_its_shared_connection() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    let app = common::app_with(move |config| config.ssh_program = ssh);
    let key = add(&app, "p@key-box").await;
    call(&app, "POST", &format!("/api/v1/hosts/{key}/check"), None).await;
    let (status, _) = call(&app, "DELETE", &format!("/api/v1/hosts/{key}"), None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let calls = std::fs::read_to_string(dir.path().join("state/calls")).unwrap();
    assert!(calls.lines().any(|l| l.starts_with("-O exit")), "{calls}");
}

/// A core linked to a host, whose `ssh` is the stand-in in `dir`.
#[cfg(unix)]
async fn linked_with_ssh(dir: &std::path::Path) -> common::App {
    use std::time::{Duration, Instant};
    let ssh = stand_in_ssh(dir);
    let registration = common::host(dir);
    let app = common::app_with(move |config| {
        config.ssh_program = ssh;
        config.host_socket = Some((registration.socket.clone(), registration.secret.clone()));
    });
    pinrail_core::runtime::watch(app.state.clone());
    let deadline = Instant::now() + Duration::from_secs(10);
    while app.state.runtime().status()["state"] != "ready" {
        assert!(Instant::now() < deadline, "the host did not connect");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    app
}

/// Whether the host still lists the terminal `id`, as `local:<id>`.
#[cfg(unix)]
async fn listed(app: &common::App, terminal: &str) -> bool {
    let (_, host) = call(app, "GET", "/api/v1/hosts/local", None).await;
    host["terminals"]["terminals"]
        .as_array()
        .or(host["terminals"].as_array())
        .into_iter()
        .flatten()
        .any(|t| format!("local:{}", t["terminal"].as_str().unwrap_or("")) == terminal)
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn opening_a_login_twice_gives_the_same_terminal() {
    let dir = tempfile::tempdir().unwrap();
    let app = linked_with_ssh(dir.path()).await;
    let pw = add(&app, "p@slow-pw-box").await;
    let path = format!("/api/v1/hosts/{pw}/login");
    let (_, first) = call(&app, "POST", &path, None).await;
    let (_, second) = call(&app, "POST", &path, None).await;
    assert!(first["terminal"].is_string(), "{first}");
    assert_eq!(first["terminal"], second["terminal"], "{first} {second}");
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn closing_an_unfinished_login_stops_its_terminal() {
    use std::time::{Duration, Instant};
    let dir = tempfile::tempdir().unwrap();
    let app = linked_with_ssh(dir.path()).await;
    let pw = add(&app, "p@slow-pw-box").await;
    let path = format!("/api/v1/hosts/{pw}/login");
    let (_, login) = call(&app, "POST", &path, None).await;
    let terminal = login["terminal"].as_str().unwrap().to_string();
    assert!(listed(&app, &terminal).await);

    let (status, _) = call(&app, "DELETE", &path, None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    // the login is gone, and the host keeps nothing of it
    let deadline = Instant::now() + Duration::from_secs(10);
    while listed(&app, &terminal).await {
        assert!(Instant::now() < deadline, "{terminal} is still listed");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    // a new login starts afresh
    let (_, again) = call(&app, "POST", &path, None).await;
    assert_ne!(again["terminal"], terminal.as_str());
}

#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_finished_login_leaves_no_terminal_behind() {
    use std::time::{Duration, Instant};
    let dir = tempfile::tempdir().unwrap();
    let app = linked_with_ssh(dir.path()).await;
    let pw = add(&app, "p@pw-box").await;
    let (_, login) = call(&app, "POST", &format!("/api/v1/hosts/{pw}/login"), None).await;
    let terminal = login["terminal"].as_str().unwrap().to_string();
    let deadline = Instant::now() + Duration::from_secs(10);
    while listed(&app, &terminal).await {
        assert!(Instant::now() < deadline, "{terminal} is still listed");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_server_added_by_its_address_takes_its_machine_s_name() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    let uname = dir.path().join("state/home/tools/uname");
    std::fs::write(
        &uname,
        "#!/bin/sh\n[ \"$1\" = -n ] && echo web-1.example.com && exit\nexec /usr/bin/uname \"$@\"\n",
    )
    .unwrap();
    std::fs::set_permissions(&uname, std::fs::Permissions::from_mode(0o755)).unwrap();
    let app = common::app_with(move |config| config.ssh_program = ssh);
    let id = add(&app, "key@10.0.0.7").await;
    let (_, listed) = call(&app, "GET", &format!("/api/v1/hosts/{id}"), None).await;
    assert_eq!(listed["name"], "10.0.0.7");
    let (_, host) = call(&app, "POST", &format!("/api/v1/hosts/{id}/check"), None).await;
    assert_eq!(host["name"], "web-1", "{host}");
    assert_eq!(host["target"], "key@10.0.0.7");
    assert_eq!(host["system"], std::env::consts::OS);
}

#[cfg(unix)]
#[tokio::test]
async fn a_server_logged_in_to_is_probed_through_its_login_shell() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    let app = common::app_with(move |config| config.ssh_program = ssh);
    let key = add(&app, "p@key-box").await;
    let (_, host) = call(&app, "POST", &format!("/api/v1/hosts/{key}/check"), None).await;
    let probe = &host["link"]["probe"];
    assert_eq!(probe["supported"], true, "{host}");
    assert!(
        probe["system"].as_str().is_some_and(|s| !s.is_empty()),
        "{probe}"
    );
    assert_eq!(
        probe["home"],
        dir.path().join("state/home").to_str().unwrap()
    );
    // the profile's PATH, which only a login shell reads, finds the agent
    assert_eq!(probe["agents"][0]["id"], "claude-code", "{probe}");
    assert_eq!(probe["agents"][0]["label"], "Claude Code");
    assert_eq!(probe["host_version"], serde_json::Value::Null);

    // checked again while logged in, it is not probed again
    call(&app, "POST", &format!("/api/v1/hosts/{key}/check"), None).await;
    let calls = std::fs::read_to_string(dir.path().join("state/calls")).unwrap();
    let probes = calls.lines().filter(|l| !l.ends_with(" true")).count();
    assert_eq!(probes, 1, "{calls}");
}

/// Makes the stand-in server's login shell say it runs Linux on x86-64.
#[cfg(unix)]
fn as_linux(dir: &std::path::Path) {
    use std::os::unix::fs::PermissionsExt;
    let uname = dir.join("state/home/tools/uname");
    std::fs::write(
        &uname,
        "#!/bin/sh\ncase \"$1\" in -m) echo x86_64 ;; *) echo Linux ;; esac\n",
    )
    .unwrap();
    std::fs::set_permissions(&uname, std::fs::Permissions::from_mode(0o755)).unwrap();
}

/// A folder of server archives, as `mise run host:archive` writes them,
/// with an x86-64 archive whose programs report `version`.
#[cfg(unix)]
fn archives(dir: &std::path::Path, version: &str) -> std::path::PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let staging = dir.join("staging");
    std::fs::create_dir_all(&staging).unwrap();
    for (program, says) in [
        ("pinrail-host", format!("pinrail-host/{version}")),
        ("pinrail", format!("pinrail {version}")),
    ] {
        let path = staging.join(program);
        std::fs::write(&path, format!("#!/bin/sh\necho '{says}'\n")).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let out = dir.join("archives");
    std::fs::create_dir_all(&out).unwrap();
    let archive = out.join(format!(
        "pinrail-host-{}-x86_64-unknown-linux-musl.tar.gz",
        pinrail_core::VERSION
    ));
    let status = std::process::Command::new("tar")
        .arg("-czf")
        .arg(&archive)
        .arg("-C")
        .arg(&staging)
        .args(["pinrail-host", "pinrail"])
        .status()
        .unwrap();
    assert!(status.success());
    out
}

#[cfg(unix)]
#[tokio::test]
async fn installing_puts_both_programs_on_the_server_and_links_pinrail() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    as_linux(dir.path());
    let folder = archives(dir.path(), pinrail_core::VERSION);
    let app = common::app_with(move |config| {
        config.ssh_program = ssh;
        config.host_archives = Some(folder);
    });
    let key = add(&app, "p@key-box").await;
    let (_, host) = call(&app, "POST", &format!("/api/v1/hosts/{key}/check"), None).await;
    assert_eq!(host["link"]["install"], "needed", "{host}");

    let (status, host) = call(&app, "POST", &format!("/api/v1/hosts/{key}/install"), None).await;
    assert_eq!(status, StatusCode::OK, "{host}");
    let home = dir.path().join("state/home");
    let bin = home.join(".local/share/pinrail/bin");
    assert!(bin.join("pinrail-host").is_file());
    assert!(bin.join("pinrail").is_file());
    assert_eq!(
        std::fs::read_link(home.join(".local/bin/pinrail")).unwrap(),
        bin.join("pinrail")
    );
    // nothing of the copy is left behind
    let left: Vec<_> = std::fs::read_dir(&bin)
        .unwrap()
        .flatten()
        .map(|e| e.file_name())
        .collect();
    assert_eq!(left.len(), 2, "{left:?}");
    // probed again, the server has this version
    assert_eq!(host["linked"], true);
    assert_eq!(host["link"]["install"], "current", "{host}");
    assert_eq!(host["link"]["probe"]["host_version"], pinrail_core::VERSION);
}

#[cfg(unix)]
#[tokio::test]
async fn another_pinrail_on_the_server_is_left_alone() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    as_linux(dir.path());
    let folder = archives(dir.path(), pinrail_core::VERSION);
    let theirs = dir.path().join("state/home/.local/bin/pinrail");
    std::fs::create_dir_all(theirs.parent().unwrap()).unwrap();
    std::fs::write(&theirs, "someone else's\n").unwrap();
    let app = common::app_with(move |config| {
        config.ssh_program = ssh;
        config.host_archives = Some(folder);
    });
    let key = add(&app, "p@key-box").await;
    call(&app, "POST", &format!("/api/v1/hosts/{key}/check"), None).await;
    let (status, host) = call(&app, "POST", &format!("/api/v1/hosts/{key}/install"), None).await;
    assert_eq!(status, StatusCode::OK, "{host}");
    assert_eq!(host["linked"], false);
    assert_eq!(
        std::fs::read_to_string(&theirs).unwrap(),
        "someone else's\n"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn programs_that_do_not_report_this_version_are_not_installed() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    as_linux(dir.path());
    // an archive whose programs are of another version
    let folder = archives(dir.path(), "0.0.1");
    let app = common::app_with(move |config| {
        config.ssh_program = ssh;
        config.host_archives = Some(folder);
    });
    let key = add(&app, "p@key-box").await;
    call(&app, "POST", &format!("/api/v1/hosts/{key}/check"), None).await;
    let (status, error) = call(&app, "POST", &format!("/api/v1/hosts/{key}/install"), None).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{error}");
    assert!(error.to_string().contains("does not run there"), "{error}");
    let bin = dir.path().join("state/home/.local/share/pinrail/bin");
    assert_eq!(std::fs::read_dir(&bin).unwrap().count(), 0);
}

#[cfg(unix)]
#[tokio::test]
async fn a_server_not_logged_in_to_is_not_installed_on() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    let app = common::app_with(move |config| config.ssh_program = ssh);
    let pw = add(&app, "p@pw-box").await;
    call(&app, "POST", &format!("/api/v1/hosts/{pw}/check"), None).await;
    let (status, _) = call(&app, "POST", &format!("/api/v1/hosts/{pw}/install"), None).await;
    assert_eq!(status, StatusCode::CONFLICT);
}

#[cfg(unix)]
#[tokio::test]
async fn a_mac_server_gets_this_macs_host_bundle_and_pinrail() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    // the stand-in server says it is a Mac with this computer's CPU
    let cpu = if std::env::consts::ARCH == "aarch64" {
        "arm64"
    } else {
        std::env::consts::ARCH
    };
    let uname = dir.path().join("state/home/tools/uname");
    std::fs::write(
        &uname,
        format!("#!/bin/sh\ncase \"$1\" in -m) echo {cpu} ;; *) echo Darwin ;; esac\n"),
    )
    .unwrap();
    std::fs::set_permissions(&uname, std::fs::Permissions::from_mode(0o755)).unwrap();
    // this Mac's programs: the host in its bundle, and the CLI
    let mine = dir.path().join("mine");
    let host = mine.join("Pinrail Host.app/Contents/MacOS/pinrail-host");
    std::fs::create_dir_all(host.parent().unwrap()).unwrap();
    std::fs::write(
        mine.join("Pinrail Host.app/Contents/Info.plist"),
        "<plist/>\n",
    )
    .unwrap();
    let version = pinrail_core::VERSION;
    let cli = mine.join("pinrail-cli");
    for (path, says) in [
        (&host, format!("pinrail-host/{version}")),
        (&cli, format!("pinrail {version}")),
    ] {
        std::fs::write(path, format!("#!/bin/sh\necho '{says}'\n")).unwrap();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let app = common::app_with(move |config| {
        config.ssh_program = ssh;
        config.host_binary = Some(host);
        config.cli_binary = Some(cli);
    });
    let mac = add(&app, "p@key-mac").await;
    let (_, before) = call(&app, "POST", &format!("/api/v1/hosts/{mac}/check"), None).await;
    assert_eq!(before["link"]["install"], "needed", "{before}");
    let (status, after) = call(&app, "POST", &format!("/api/v1/hosts/{mac}/install"), None).await;
    assert_eq!(status, StatusCode::OK, "{after}");
    let bin = dir.path().join("state/home/.local/share/pinrail/bin");
    // the bundle arrives whole, and pinrail-host is a link into it
    assert!(bin.join("Pinrail Host.app/Contents/Info.plist").is_file());
    assert_eq!(
        std::fs::read_link(bin.join("pinrail-host")).unwrap(),
        std::path::Path::new("Pinrail Host.app/Contents/MacOS/pinrail-host")
    );
    assert!(bin.join("pinrail").is_file());
    assert_eq!(after["link"]["probe"]["host_version"], version, "{after}");
}

/// Sends a request and drops it after `after`, as a window that closes
/// does.
#[cfg(unix)]
async fn cancelled(app: &common::App, method: &str, path: &str, after: Duration) {
    let dropped = tokio::time::timeout(after, call(app, method, path, None)).await;
    assert!(
        dropped.is_err(),
        "{method} {path} ended before it was dropped"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn a_check_whose_request_is_dropped_still_ends() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    let app = common::app_with(move |config| config.ssh_program = ssh);
    let lag = add(&app, "p@lag-key-box").await;
    let path = format!("/api/v1/hosts/{lag}/check");
    cancelled(&app, "POST", &path, Duration::from_millis(300)).await;
    // a check later finds the server logged in, not a check stuck midway
    let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
    loop {
        let (_, host) = call(&app, "POST", &path, None).await;
        if host["link"]["state"] == "logged_in" {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "{host}");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}

#[cfg(unix)]
#[tokio::test]
async fn an_install_whose_request_is_dropped_still_ends() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    as_linux(dir.path());
    let folder = archives(dir.path(), pinrail_core::VERSION);
    let app = common::app_with(move |config| {
        config.ssh_program = ssh;
        config.host_archives = Some(folder);
    });
    let lag = add(&app, "p@lag-key-box").await;
    call(&app, "POST", &format!("/api/v1/hosts/{lag}/check"), None).await;
    let path = format!("/api/v1/hosts/{lag}/install");
    cancelled(&app, "POST", &path, Duration::from_millis(1500)).await;
    // the install goes on to its end, and the server can be installed on again
    let deadline = tokio::time::Instant::now() + Duration::from_secs(30);
    loop {
        let (_, host) = call(&app, "GET", &format!("/api/v1/hosts/{lag}"), None).await;
        if host["link"]["install"] == "current" {
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "{host}");
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let (status, host) = call(&app, "POST", &path, None).await;
    assert_eq!(status, StatusCode::OK, "{host}");
}

#[cfg(unix)]
#[tokio::test]
async fn a_destination_is_checked_before_it_is_added() {
    let dir = tempfile::tempdir().unwrap();
    let ssh = stand_in_ssh(dir.path());
    let app = common::app_with(move |config| config.ssh_program = ssh);
    let tried = async |target: &str| {
        let body = json!({ "target": target });
        call(&app, "POST", "/api/v1/hosts/try", Some(body)).await
    };

    let (status, found) = tried("p@key-box").await;
    assert_eq!(status, StatusCode::OK, "{found}");
    assert_eq!(found, json!({ "state": "logged_in" }));
    let (_, found) = tried("p@pw-box").await;
    assert_eq!(found["state"], "login_needed", "{found}");
    assert_eq!(
        found["message"],
        "p@pw-box: Permission denied (publickey,password)."
    );
    let (_, found) = tried("p@down-box").await;
    assert_eq!(found["state"], "unreachable", "{found}");
    assert_eq!(
        found["message"],
        "ssh: connect to host p@down-box port 22: Connection refused"
    );
    let (status, _) = tried("").await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);

    // nothing is added
    let (_, listed) = call(&app, "GET", "/api/v1/hosts", None).await;
    assert_eq!(listed["hosts"].as_array().unwrap().len(), 1, "{listed}");
}
