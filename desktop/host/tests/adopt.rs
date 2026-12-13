//! A host that is killed ends no agent: the holder keeps the program and
//! its PTY, and the next host takes the terminal back, with its screen
//! rebuilt from the output ring, and goes on reading and typing.

use crate::common;

use std::time::{Duration, Instant};

use pinrail_host::client::Client;
use serde_json::{Value, json};

use common::{folders, serve};

fn connect(host: &common::Host) -> Client {
    Client::connect(&host.registration).unwrap()
}

fn text(client: &mut Client, terminal: &str) -> String {
    client
        .call("terminal.text", json!({"terminal": terminal, "lines": 100}))
        .unwrap()["text"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

fn wait_for(client: &mut Client, terminal: &str, wanted: &str) -> String {
    let deadline = Instant::now() + common::within(15);
    loop {
        let screen = text(client, terminal);
        if screen.contains(wanted) {
            return screen;
        }
        assert!(Instant::now() < deadline, "no {wanted:?} in {screen:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn listed(client: &mut Client) -> Vec<Value> {
    client
        .call("terminal.list", json!({}))
        .unwrap()
        .as_array()
        .cloned()
        .unwrap_or_default()
}

/// A holder that dies, as a crash would end it: the host starts another
/// holder for the next terminal. The program of the one it kept can go on,
/// as the host holds its terminal too.
#[test]
fn a_host_goes_on_after_its_holder_dies() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = connect(&host);
    // a terminal, and the holder that started its program: its parent
    let spawn = |client: &mut Client, script: &str| {
        let spawned = client
            .call(
                "terminal.spawn",
                json!({"argv": common::shell(script), "cwd": folders.runtime,
                       "cols": 80, "rows": 24, "env": {"PATH": common::path()},
                       "env_base": "host"}),
            )
            .unwrap();
        let pid = spawned["pid"].as_u64().unwrap() as u32;
        let holder = pinrail_runtime::process::process(pid).unwrap().parent;
        (spawned["terminal"].as_str().unwrap().to_string(), holder)
    };
    let (first, old_holder) = spawn(&mut client, "echo ready; sleep 300");
    wait_for(&mut client, &first, "ready");
    let old = pinrail_runtime::process::process(old_holder).unwrap();
    common::kill_holders_only(&host.holders);
    // the next one starts and runs, whether the host has seen its holder
    // go by now or learns it from the spawn that fails
    let (second, new_holder) = spawn(&mut client, "echo again; sleep 300");
    wait_for(&mut client, &second, "again");
    assert_ne!(new_holder, old_holder, "the holder that died started it");
    let deadline = Instant::now() + common::within(15);
    while pinrail_runtime::process::process(old_holder).is_some_and(|p| p.started == old.started) {
        assert!(Instant::now() < deadline, "the first holder still runs");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// More terminals than one message from the holder can carry the
/// descriptors of, as a host with many agents has.
#[test]
fn a_new_host_adopts_more_terminals_than_one_message_carries() {
    const TERMINALS: usize = 100;
    let folders = folders();
    let mut first = serve(&folders, &[]);
    let mut client = connect(&first);
    for _ in 0..TERMINALS {
        client
            .call(
                "terminal.spawn",
                json!({"argv": common::sleep(300), "cwd": folders.runtime,
                       "cols": 80, "rows": 24, "env": {"PATH": common::path()},
                       "env_base": "host"}),
            )
            .unwrap();
    }
    assert_eq!(listed(&mut client).len(), TERMINALS);
    let _ = first.child.kill();
    let _ = first.child.wait();
    drop(client);
    let _holders = common::KillsHolders(first.holders.clone());
    first.holders = folders.data.join("none");
    drop(first);

    let second = serve(&folders, &[]);
    let mut client = connect(&second);
    assert_eq!(listed(&mut client).len(), TERMINALS);
}

#[test]
fn a_new_host_adopts_the_agents_of_a_host_that_was_killed() {
    let folders = folders();
    let mut first = serve(&folders, &[]);
    let mut client = connect(&first);
    let spawned = client
        .call(
            "terminal.spawn",
            json!({"argv": common::shell("echo ready; while read line; do echo got:$line; done"),
                   "cwd": folders.runtime, "cols": 80, "rows": 24,
                   "env": {"PATH": common::path()}, "env_base": "host",
                   "labels": {"run": "run_1"}}),
        )
        .unwrap();
    let terminal = spawned["terminal"].as_str().unwrap().to_string();
    let pid = spawned["pid"].as_u64().unwrap();
    wait_for(&mut client, &terminal, "ready");

    // the host dies without a word
    let _ = first.child.kill();
    let _ = first.child.wait();
    drop(client);
    let holders = first.holders.clone();
    // the next host must not kill the holders when this one is dropped
    let _holders = common::KillsHolders(first.holders.clone());
    first.holders = folders.data.join("none");
    drop(first);

    let second = serve(&folders, &[]);
    let mut client = connect(&second);
    let terminals = listed(&mut client);
    assert_eq!(terminals.len(), 1, "{terminals:?}");
    assert_eq!(terminals[0]["terminal"], terminal.as_str());
    assert_eq!(terminals[0]["pid"], pid);
    assert_eq!(terminals[0]["labels"]["run"], "run_1");
    // the screen, rebuilt from the output ring
    wait_for(&mut client, &terminal, "ready");

    // the program still reads what is typed, and the host what it writes
    client
        .call(
            "terminal.submit",
            json!({"terminal": terminal, "text": "hello", "bracketed": false, "anyway": true}),
        )
        .unwrap();
    wait_for(&mut client, &terminal, "got:hello");
    assert_eq!(second.holders, holders);
}

#[test]
fn a_host_starts_new_terminals_under_a_holder_of_its_own_build() {
    let folders = folders();
    // a copy at another path stands for the build before an update
    let old = folders.home.join("old-build");
    std::fs::create_dir(&old).unwrap();
    let old = common::host_copy(&old);
    let parent = |pid: u64| pinrail_runtime::process::process(pid as u32).map(|p| p.parent);

    // its holder exits a second after its last terminal, not 30 seconds
    let mut first = common::serve_of(&old, &folders, &["--holder-idle-exit", "1"]);
    let mut client = connect(&first);
    let spawned = client
        .call(
            "terminal.spawn",
            json!({"argv": common::shell("echo ready; read line; echo got:$line"),
                   "cwd": folders.runtime, "cols": 80, "rows": 24,
                   "env": {"PATH": common::path()}, "env_base": "host"}),
        )
        .unwrap();
    let before = spawned["terminal"].as_str().unwrap().to_string();
    let old_holder = parent(spawned["pid"].as_u64().unwrap()).unwrap();
    wait_for(&mut client, &before, "ready");

    // the update: the old build's host goes, and its holder stays
    let _ = first.child.kill();
    let _ = first.child.wait();
    drop(client);
    let _holders = common::KillsHolders(first.holders.clone());
    first.holders = folders.data.join("none");
    drop(first);

    let second = serve(&folders, &[]);
    let mut client = connect(&second);
    assert_eq!(listed(&mut client).len(), 1);
    let spawned = client
        .call(
            "terminal.spawn",
            json!({"argv": common::sleep(600), "cwd": folders.runtime, "cols": 80, "rows": 24,
                   "env_base": "host"}),
        )
        .unwrap();
    let new_holder = parent(spawned["pid"].as_u64().unwrap()).unwrap();
    assert_ne!(new_holder, old_holder, "the old build's holder started it");

    // the old holder still serves the terminal it keeps
    client
        .call(
            "terminal.submit",
            json!({"terminal": before, "text": "hello", "bracketed": false, "anyway": true}),
        )
        .unwrap();
    wait_for(&mut client, &before, "got:hello");

    // and exits once that terminal has ended, while the host runs on
    let deadline = Instant::now() + common::within(15);
    while pinrail_runtime::process::process(old_holder).is_some() {
        assert!(Instant::now() < deadline, "the old holder kept running");
        std::thread::sleep(Duration::from_millis(200));
    }
    assert!(pinrail_runtime::process::process(new_holder).is_some());
    drop(second);
}

#[test]
fn a_program_the_holder_keeps_without_a_record_is_stopped() {
    let folders = folders();
    let mut first = serve(&folders, &[]);
    let mut client = connect(&first);
    let spawned = client
        .call(
            "terminal.spawn",
            json!({"argv": common::sleep(600), "cwd": folders.runtime, "cols": 80, "rows": 24,
                   "env_base": "host"}),
        )
        .unwrap();
    let pid = spawned["pid"].as_u64().unwrap() as u32;
    let _ = first.child.kill();
    let _ = first.child.wait();
    drop(client);
    let _holders = common::KillsHolders(first.holders.clone());
    first.holders = folders.data.join("none");
    drop(first);
    // a spawn whose record the host never wrote, as after a crash in the
    // middle of one
    std::fs::write(folders.data.join("host/terminals.json"), "[]").unwrap();

    let second = serve(&folders, &[]);
    let mut client = connect(&second);
    assert!(listed(&mut client).is_empty());
    let deadline = Instant::now() + common::within(10);
    // what `common::sleep` runs
    let name = if cfg!(windows) { "ping" } else { "sleep" };
    while pinrail_runtime::process::process(pid).is_some_and(|p| p.name == name) {
        assert!(Instant::now() < deadline, "the program kept running");
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(second);
}

#[test]
fn the_holder_starts_a_host_when_none_comes_back() {
    let folders = folders();
    let mut first = serve(&folders, &[]);
    let mut client = connect(&first);
    let spawned = client
        .call(
            "terminal.spawn",
            json!({"argv": common::shell("echo ready; while read line; do echo got:$line; done"),
                   "cwd": folders.runtime, "cols": 80, "rows": 24,
                   "env": {"PATH": common::path()}, "env_base": "host"}),
        )
        .unwrap();
    let terminal = spawned["terminal"].as_str().unwrap().to_string();
    wait_for(&mut client, &terminal, "ready");
    let old = first.registration.pid;
    let _ = first.child.kill();
    let _ = first.child.wait();
    drop(client);
    let holders = first.holders.clone();
    let _holders = common::KillsHolders(first.holders.clone());
    first.holders = folders.data.join("none");
    drop(first);

    // nobody starts a host: the holder does, within about 5 seconds
    let path = common::registration_path(&folders);
    let deadline = Instant::now() + common::within(20);
    let registration = loop {
        if let Some(registration) = pinrail_host::registration::Registration::read(&path)
            && registration.pid != old
            && Client::connect(&registration).is_ok()
        {
            break registration;
        }
        assert!(Instant::now() < deadline, "no host was started");
        std::thread::sleep(Duration::from_millis(100));
    };
    let mut client = Client::connect(&registration).unwrap();
    let deadline = Instant::now() + common::within(10);
    while listed(&mut client).is_empty() {
        assert!(Instant::now() < deadline, "the new host adopted nothing");
        std::thread::sleep(Duration::from_millis(50));
    }
    wait_for(&mut client, &terminal, "ready");
    // the host the holder started, and the holder, end with the test
    common::kill(registration.pid);
    common::kill_holders(&holders);
}

/// Hands the first host's terminal over in `format`, and returns what the
/// second host shows.
fn hand_over_in(format: &str) {
    let folders = folders();
    let mut first = serve(&folders, &[]);
    let mut client = connect(&first);
    let spawned = client
        .call(
            "terminal.spawn",
            json!({"argv": common::shell("printf '\\033]2;Agent title\\007'; echo ready; read go; echo after:$go; while read line; do echo got:$line; done"),
                   "cwd": folders.runtime, "cols": 80, "rows": 24,
                   "env": {"PATH": common::path()}, "env_base": "host",
                   "labels": {"run": "run_1"}}),
        )
        .unwrap();
    let terminal = spawned["terminal"].as_str().unwrap().to_string();
    let pid = spawned["pid"].as_u64().unwrap();
    wait_for(&mut client, &terminal, "ready");

    // an update: the old host hands over and exits, its agents running
    client
        .call(
            "host.stop",
            json!({"stop_terminals": false, "formats": [format, "vt"]}),
        )
        .ok();
    assert!(common::exits_within(&mut first, common::within(10)));
    let file = folders
        .data
        .join(format!("host/handover/{terminal}.handover"));
    let header = std::fs::read(&file).unwrap();
    let header: Value =
        serde_json::from_slice(&header[..header.iter().position(|&b| b == b'\n').unwrap()])
            .unwrap();
    assert_eq!(header["format"], format);
    drop(client);
    let _holders = common::KillsHolders(first.holders.clone());
    first.holders = folders.data.join("none");
    drop(first);

    let second = serve(&folders, &[]);
    let mut client = connect(&second);
    let terminals = listed(&mut client);
    assert_eq!(terminals[0]["pid"], pid);
    assert!(!file.exists(), "the hand-over file was kept");
    let screen = wait_for(&mut client, &terminal, "ready");
    assert!(!screen.contains("after:"), "{screen}");
    client
        .call(
            "terminal.submit",
            json!({"terminal": terminal, "text": "now", "bracketed": false, "anyway": true}),
        )
        .unwrap();
    wait_for(&mut client, &terminal, "after:now");
    drop(second);
}

#[test]
fn an_update_hands_the_screens_over_as_a_paint() {
    hand_over_in("vt");
}

#[test]
fn an_update_hands_the_screens_over_as_a_binary_snapshot() {
    hand_over_in(&format!(
        "ghostty-bin;vt-{}",
        pinrail_screen::ghostty::version()
    ));
}

#[test]
fn a_new_host_shows_the_last_screen_of_a_terminal_that_ended_under_the_last() {
    let folders = folders();
    let mut first = serve(&folders, &[]);
    let mut client = connect(&first);
    let spawned = client
        .call(
            "terminal.spawn",
            json!({"argv": common::shell("echo the last words; sleep 0.2"),
                   "cwd": folders.runtime, "cols": 80, "rows": 24,
                   "env": {"PATH": common::path()}, "env_base": "host"}),
        )
        .unwrap();
    let terminal = spawned["terminal"].as_str().unwrap().to_string();
    let deadline = Instant::now() + common::within(15);
    while !listed(&mut client)
        .iter()
        .any(|t| t["terminal"] == terminal.as_str() && !t["ended_at"].is_null())
    {
        assert!(Instant::now() < deadline, "the terminal did not end");
        std::thread::sleep(Duration::from_millis(50));
    }
    // and its record says so: the host writes terminals.json about once a
    // second, and a killed host writes nothing more
    let records = folders.data.join("host/terminals.json");
    while !std::fs::read_to_string(&records)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .and_then(|all| all.as_array().cloned())
        .unwrap_or_default()
        .iter()
        .any(|r| r["id"] == terminal.as_str() && !r["ended_at"].is_null())
    {
        assert!(Instant::now() < deadline, "the record did not say it ended");
        std::thread::sleep(Duration::from_millis(50));
    }

    let _ = first.child.kill();
    let _ = first.child.wait();
    drop(client);
    let _holders = common::KillsHolders(first.holders.clone());
    first.holders = folders.data.join("none");
    drop(first);

    let second = serve(&folders, &[]);
    let mut client = connect(&second);
    let screen = client
        .call("terminal.screen", json!({"terminal": terminal}))
        .unwrap();
    assert!(
        screen["paint"].as_str().unwrap().contains("the last words"),
        "{screen}"
    );
    assert_eq!(
        (screen["cols"].as_u64(), screen["rows"].as_u64()),
        (Some(80), Some(24))
    );
}

/// The released host that `PINRAIL_HOST_RELEASED` names, which CI
/// downloads from the latest release on Linux and macOS; none elsewhere.
fn released_host() -> Option<std::path::PathBuf> {
    match std::env::var_os("PINRAIL_HOST_RELEASED") {
        Some(path) => Some(path.into()),
        None => {
            assert!(
                std::env::var_os("CI").is_none() || cfg!(windows),
                "CI must name the last release's pinrail-host in PINRAIL_HOST_RELEASED"
            );
            eprintln!("skipped: PINRAIL_HOST_RELEASED names no released pinrail-host");
            None
        }
    }
}

/// The holder's protocol is frozen: after an update, this build's host
/// takes over the terminals that the last release's holder keeps, and
/// again after it is restarted itself.
#[test]
fn a_host_adopts_the_terminals_of_the_last_releases_holder() {
    let Some(released) = released_host() else {
        return;
    };
    let folders = folders();
    let mut old = common::serve_of(&released, &folders, &[]);
    let mut client = connect(&old);
    let spawned = client
        .call(
            "terminal.spawn",
            json!({"argv": common::shell("echo ready; read line; echo got:$line; read line; exit 3"),
                   "cwd": folders.runtime, "cols": 80, "rows": 24,
                   "env": {"PATH": common::path()}, "env_base": "host"}),
        )
        .unwrap();
    let terminal = spawned["terminal"].as_str().unwrap().to_string();
    let pid = spawned["pid"].as_u64().unwrap();
    wait_for(&mut client, &terminal, "ready");

    // the update: the released host goes, and its holder stays
    let _ = old.child.kill();
    let _ = old.child.wait();
    drop(client);
    let _holders = common::KillsHolders(old.holders.clone());
    old.holders = folders.data.join("none");
    drop(old);

    // this build's host adopts the terminal, with its screen
    let mut new = serve(&folders, &[]);
    let mut client = connect(&new);
    let terminals = listed(&mut client);
    assert_eq!(terminals.len(), 1, "{terminals:?}");
    assert_eq!(terminals[0]["terminal"], terminal.as_str());
    assert_eq!(terminals[0]["pid"], pid);
    wait_for(&mut client, &terminal, "ready");
    client
        .call(
            "terminal.submit",
            json!({"terminal": terminal, "text": "hello", "bracketed": false, "anyway": true}),
        )
        .unwrap();
    wait_for(&mut client, &terminal, "got:hello");

    // and once more after it is killed itself; the screen is rebuilt from
    // the output ring, which may lack the last 2 ms of output before a kill
    let _ = new.child.kill();
    let _ = new.child.wait();
    drop(client);
    new.holders = folders.data.join("none");
    drop(new);
    let again = serve(&folders, &[]);
    let mut client = connect(&again);
    assert_eq!(listed(&mut client).len(), 1);
    wait_for(&mut client, &terminal, "ready");

    // the program's exit reaches the host through the old holder
    client
        .call(
            "terminal.submit",
            json!({"terminal": terminal, "text": "bye", "bracketed": false, "anyway": true}),
        )
        .unwrap();
    let deadline = Instant::now() + common::within(15);
    loop {
        let terminals = listed(&mut client);
        if let Some(exit) = terminals[0].get("exit") {
            assert_eq!(exit, &json!({"code": 3}), "{terminals:?}");
            break;
        }
        assert!(Instant::now() < deadline, "no exit in {terminals:?}");
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(again);
}
