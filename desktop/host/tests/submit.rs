//! `terminal.submit` types a message into the program: after a starting
//! program goes quiet, inside a paste its text cannot end, then the submit
//! keys once the output settles, with the person's keys held meanwhile.

use crate::common;

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use pinrail_host::client::{CallError, Client};
use pinrail_host::events::Events;
use pinrail_host::records::Records;
use pinrail_host::terminal::{self, Context, Input, Submit, SubmitError, Terminal};
use serde_json::{Value, json};

use common::{Folders, folders, serve};

/// A program that reads `count` bytes raw and shows them as `od -c` does.
fn reader(count: usize, before: &str) -> String {
    format!(
        "stty raw -echo; {before} echo ready; \
         r=$(dd bs=1 count={count} 2>/dev/null | od -An -c | tr -s ' \\n' ' '); \
         printf '\\r\\ngot:%s\\r\\n' \"$r\"; sleep 5"
    )
}

/// Turns on bracketed paste, as an agent does when it starts.
const BRACKETED: &str = "printf '\\033[?2004h';";

fn spawn(client: &mut Client, folders: &Folders, script: &str) -> (String, u64) {
    let spawned = client
        .call(
            "terminal.spawn",
            json!({
                "argv": common::shell(script),
                "cwd": folders.runtime,
                "cols": 120,
                "rows": 24,
                "env_base": "host",
            }),
        )
        .unwrap();
    (
        spawned["terminal"].as_str().unwrap().to_string(),
        spawned["pid"].as_u64().unwrap(),
    )
}

fn screen_shows(client: &mut Client, id: &str, text: &str) -> String {
    let deadline = Instant::now() + common::within(10);
    loop {
        let screen = client
            .call("terminal.text", json!({"terminal": id, "lines": 0}))
            .unwrap()["text"]
            .as_str()
            .unwrap()
            .to_string();
        if screen.contains(text) || Instant::now() > deadline {
            return screen;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

fn code(error: CallError) -> String {
    match error {
        CallError::Rpc(error) => error["data"]["code"].as_str().unwrap().to_string(),
        other => panic!("{other}"),
    }
}

#[test]
fn the_message_is_pasted_without_its_end_marker_then_submitted() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = Client::connect(&host.registration).unwrap();
    // ESC [ 200 ~, "hi", ESC [ 201 ~, CR
    let (id, pid) = spawn(&mut client, &folders, &reader(15, BRACKETED));
    screen_shows(&mut client, &id, "ready");
    let typed = client
        .call(
            "terminal.submit",
            json!({
                "terminal": id,
                "text": "h\u{1b}[201~i",
                "bracketed": true,
                "settle_ms": 50,
                "max_ms": 1000,
                "startup_quiet_ms": 0,
                "submit": "\r",
                "expect_pid": pid,
            }),
        )
        .unwrap();
    assert_eq!(typed, json!({"ok": true}));
    let screen = screen_shows(&mut client, &id, "got:");
    assert!(
        screen.contains("got: 033 [ 2 0 0 ~ h i 033 [ 2 0 1 ~ \\r"),
        "{screen}"
    );
}

// On Windows the host cannot see the mode, which ConPTY keeps to itself,
// and pastes bracketed whenever the plan says: the test below
#[cfg(not(windows))]
#[test]
fn a_program_that_has_not_turned_on_bracketed_paste_gets_the_text_alone() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = Client::connect(&host.registration).unwrap();
    // "hi", CR
    let (id, pid) = spawn(&mut client, &folders, &reader(3, ""));
    screen_shows(&mut client, &id, "ready");
    client
        .call(
            "terminal.submit",
            json!({
                "terminal": id,
                "text": "hi",
                "bracketed": true,
                "settle_ms": 50,
                "max_ms": 1000,
                "startup_quiet_ms": 0,
                "submit": "\r",
                "expect_pid": pid,
            }),
        )
        .unwrap();
    let screen = screen_shows(&mut client, &id, "got:");
    assert!(screen.contains("got: h i \\r"), "{screen}");
}

#[cfg(windows)]
#[test]
fn on_windows_the_paste_is_bracketed_as_the_plan_says_whatever_mode_the_program_turned_on() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = Client::connect(&host.registration).unwrap();
    // ESC [ 200 ~, "hi", ESC [ 201 ~, CR: a program reading raw input gets
    // the markers, which a Windows console program reads as a paste
    let (id, pid) = spawn(&mut client, &folders, &reader(15, ""));
    screen_shows(&mut client, &id, "ready");
    client
        .call(
            "terminal.submit",
            json!({
                "terminal": id,
                "text": "hi",
                "bracketed": true,
                "settle_ms": 50,
                "max_ms": 1000,
                "startup_quiet_ms": 0,
                "submit": "\r",
                "expect_pid": pid,
            }),
        )
        .unwrap();
    let screen = screen_shows(&mut client, &id, "got:");
    assert!(
        screen.contains("got: 033 [ 2 0 0 ~ h i 033 [ 2 0 1 ~ \\r"),
        "{screen}"
    );
}

#[test]
fn the_submit_key_follows_the_kitty_keyboard_mode_the_program_turned_on() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = Client::connect(&host.registration).unwrap();
    // asks for every key as an escape code; "hi", ESC [ 1 3 u. Typed, not
    // pasted: on Windows a paste is bracketed whatever the program's mode
    let (id, pid) = spawn(&mut client, &folders, &reader(7, "printf '\\033[>8u';"));
    screen_shows(&mut client, &id, "ready");
    client
        .call(
            "terminal.submit",
            json!({
                "terminal": id,
                "text": "hi",
                "bracketed": false,
                "settle_ms": 50,
                "max_ms": 1000,
                "startup_quiet_ms": 0,
                "submit": "\r",
                "expect_pid": pid,
            }),
        )
        .unwrap();
    let screen = screen_shows(&mut client, &id, "got:");
    assert!(screen.contains("got: h i 033 [ 1 3 u"), "{screen}");
}

#[test]
fn a_program_that_reports_focus_is_told_it_has_it_while_a_message_is_typed() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = Client::connect(&host.registration).unwrap();
    // asks for focus reports, with no window showing it, and reads the
    // focus out it is told of at once, then focus in, "hi", CR and focus
    // out. A count, not a pause: a raw read on Windows does not wait
    let script = reader(12, "printf '\\033[?1004h';");
    let (id, pid) = spawn(&mut client, &folders, &script);
    screen_shows(&mut client, &id, "ready");
    client
        .call(
            "terminal.submit",
            json!({
                "terminal": id,
                "text": "hi",
                "bracketed": false,
                "settle_ms": 50,
                "max_ms": 1000,
                "startup_quiet_ms": 0,
                "submit": "\r",
                "expect_pid": pid,
            }),
        )
        .unwrap();
    let screen = screen_shows(&mut client, &id, "got:");
    // focus in, the message, then focus out again, as it is
    assert!(screen.contains("033 [ I h i \\r 033 [ O"), "{screen}");
}

#[test]
fn the_keys_that_clear_the_input_come_first_and_the_paste_once_it_settles() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = Client::connect(&host.registration).unwrap();
    // reads the clear key, answers it, takes what else came within a tenth
    // of a second, then the paste and the submit key
    let script = "stty raw -echo; printf '\\033[?2004h'; echo ready; \
         c=$(dd bs=1 count=1 2>/dev/null | od -An -c | tr -s ' \\n' ' '); printf 'cleared\\r\\n'; \
         stty min 0 time 1; e=$(dd bs=1 count=64 2>/dev/null | od -An -c | tr -s ' \\n' ' '); \
         stty min 1 time 0; r=$(dd bs=1 count=15 2>/dev/null | od -An -c | tr -s ' \\n' ' '); \
         printf '\\r\\ngot: clear=[%s] early=[%s] rest=[%s]\\r\\n' \"$c\" \"$e\" \"$r\"; sleep 5";
    let (id, pid) = spawn(&mut client, &folders, script);
    screen_shows(&mut client, &id, "ready");
    // the paste waits longer on Windows, where the program takes longer
    // than that tenth of a second to start each of its commands
    let (settle_ms, max_ms) = if cfg!(windows) {
        (3_000, 10_000)
    } else {
        (300, 2_000)
    };
    client
        .call(
            "terminal.submit",
            json!({
                "terminal": id,
                "text": "hi",
                "bracketed": true,
                "clear": "\u{15}",
                "settle_ms": settle_ms,
                "max_ms": max_ms,
                "startup_quiet_ms": 0,
                "submit": "\r",
                "expect_pid": pid,
            }),
        )
        .unwrap();
    let screen = screen_shows(&mut client, &id, "got:");
    // Cursor drops a paste written with the key that clears its input
    assert!(screen.contains("clear=[ 025 ]"), "{screen}");
    assert!(
        screen.contains("early=[ ]") || screen.contains("early=[]"),
        "{screen}"
    );
    assert!(
        screen.contains("rest=[ 033 [ 2 0 0 ~ h i 033 [ 2 0 1 ~ \\r ]"),
        "{screen}"
    );
}

#[test]
fn a_starting_program_is_left_to_go_quiet_first() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = Client::connect(&host.registration).unwrap();
    // draws for a second before it reads
    let (id, _) = spawn(
        &mut client,
        &folders,
        &reader(
            3,
            "i=0; while [ $i -lt 20 ]; do echo drawing; sleep 0.05; i=$((i+1)); done;",
        ),
    );
    // Git's shell on Windows takes seconds to start, quiet all the while,
    // and can pause between two lines for longer than a program that
    // draws does: there the message is sent once the program has started
    // to draw, and waits for a longer quiet. Elsewhere each line starts a
    // `sleep`, which on a busy machine, as under the whole suite, can take
    // a few hundred milliseconds
    let quiet_ms = if cfg!(windows) {
        screen_shows(&mut client, &id, "drawing");
        1_500
    } else {
        800
    };
    let started = Instant::now();
    client
        .call(
            "terminal.submit",
            json!({
                "terminal": id,
                "text": "ok",
                "bracketed": false,
                "settle_ms": 0,
                "max_ms": 0,
                "startup_quiet_ms": quiet_ms,
            }),
        )
        .unwrap();
    assert!(
        started.elapsed() >= Duration::from_millis(1_000),
        "{:?}",
        started.elapsed()
    );
    // it had drawn everything by then: `ready` follows the last line
    let screen = screen_shows(&mut client, &id, "");
    assert!(screen.contains("ready"), "{screen}");
    let screen = screen_shows(&mut client, &id, "got:");
    assert!(screen.contains("got: o k \\r"), "{screen}");
}

// ConPTY buffers input differently, and a full buffer does not hold back
// the writer the same way
#[cfg(unix)]
#[test]
fn the_submit_keys_wait_until_a_program_that_reads_late_has_taken_the_paste() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = Client::connect(&host.registration).unwrap();
    // busy for a second, quiet all the while, then reads until its input
    // pauses for a fifth of a second and shows the last byte it got
    let script = "stty raw -echo; echo ready; sleep 1; stty min 0 time 2; \
         l=$(dd bs=65536 2>/dev/null | tail -c 1 | od -An -c | tr -d ' \\n'); \
         printf '\\r\\nlast:[%s]\\r\\n' \"$l\"; sleep 5";
    let (id, pid) = spawn(&mut client, &folders, script);
    screen_shows(&mut client, &id, "ready");
    // larger than the PTY's input buffer, so that writing it waits for
    // the program to read
    let text = "a".repeat(1 << 20);
    client
        .call(
            "terminal.submit",
            json!({
                "terminal": id,
                "text": text,
                "bracketed": false,
                "settle_ms": 150,
                "max_ms": 1000,
                "startup_quiet_ms": 0,
                "submit": "\r",
                "expect_pid": pid,
            }),
        )
        .unwrap();
    let screen = screen_shows(&mut client, &id, "last:");
    // the carriage return came after the pause, not with the paste
    assert!(screen.contains("last:[a]"), "{screen}");
}

#[test]
fn a_message_is_refused_when_another_program_holds_the_terminal_or_it_ended() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = Client::connect(&host.registration).unwrap();
    let (id, pid) = spawn(&mut client, &folders, "echo ready; sleep 30");
    screen_shows(&mut client, &id, "ready");
    let wrong = client
        .call(
            "terminal.submit",
            json!({"terminal": id, "text": "x", "expect_pid": pid + 100_000}),
        )
        .unwrap_err();
    assert_eq!(code(wrong), "not_foreground");

    let (ended, _) = spawn(&mut client, &folders, "exit 0");
    let deadline = Instant::now() + common::within(5);
    loop {
        let list: Value = client.call("terminal.list", json!({})).unwrap();
        if list
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["terminal"] == ended.as_str() && t.get("ended_at").is_some())
        {
            break;
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(20));
    }
    let refused = client
        .call("terminal.submit", json!({"terminal": ended, "text": "x"}))
        .unwrap_err();
    assert_eq!(code(refused), "exited");
    client
        .call("terminal.stop", json!({"terminal": id}))
        .unwrap();
}

/// A terminal started without a host.
fn terminal(script: &str) -> (Terminal, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let context = Context {
        events: Arc::new(Events::default()),
        records: Arc::new(Records::new(dir.path().join("terminals.json"))),
        screens: dir.path().join("screens"),
        controlled: Arc::new(AtomicBool::new(false)),
    };
    let env: BTreeMap<String, String> = [("PATH".to_string(), common::path())].into();
    let local = common::spawn_local(&common::shell(script), dir.path(), &env, (120, 24)).unwrap();
    let screen = terminal::screen(120, 24, 100).unwrap();
    let terminal = Terminal::start(
        "t_test".to_string(),
        local.spawned,
        json!({}),
        (120, 24),
        screen,
        context,
        pinrail_host::terminal::Holding {
            forget: local.forget,
            ring: None,
            held: Vec::new(),
        },
    )
    .unwrap();
    // the program is this process's child, not a holder's
    let report = terminal.exit_reporter();
    let wait = local.wait;
    std::thread::spawn(move || report(wait()));
    (terminal, dir)
}

async fn shows(terminal: &Terminal, text: &str) -> String {
    let deadline = Instant::now() + common::within(10);
    loop {
        let screen = terminal.text_request(0).await.unwrap();
        if screen.contains(text) || Instant::now() > deadline {
            return screen;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn message(text: &str, settle: Duration) -> Submit {
    Submit {
        text: text.to_string(),
        bracketed: false,
        settle,
        max: Duration::from_secs(2),
        startup_quiet: Duration::ZERO,
        clear: String::new(),
        submit: "\r".to_string(),
        expect_pid: None,
        idle_since: None,
        anyway: false,
        unless_blocked: false,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_person_s_keys_wait_until_the_message_is_submitted() {
    let (terminal, _dir) = terminal(&reader(5, ""));
    shows(&terminal, "ready").await;
    let typed = terminal.submit(message("ab", Duration::from_millis(300)));
    // the person types while the message settles
    tokio::time::sleep(Duration::from_millis(100)).await;
    terminal.input(b"Z".to_vec(), Input::Person);
    terminal.input(b"Y".to_vec(), Input::Person);
    typed.await.unwrap();
    let screen = shows(&terminal, "got:").await;
    assert!(screen.contains("got: a b \\r Z Y"), "{screen}");
}

// ConPTY drops the status records a program writes
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread")]
async fn a_message_is_not_typed_into_a_menu_that_opens_while_it_waits() {
    // the menu opens after the message starts to wait for the program to go
    // quiet, and reads one key
    let (terminal, _dir) = terminal(
        "stty raw -echo; echo ready; sleep 0.3; \
         printf '\\033]7501;state=blocked:app=claude-code\\033\\\\menu'; \
         r=$(dd bs=1 count=1 2>/dev/null | od -An -c | tr -s ' \\n' ' '); \
         printf '\\r\\ngot:%s\\r\\n' \"$r\"; sleep 5",
    );
    shows(&terminal, "ready").await;
    let waiting = Submit {
        startup_quiet: Duration::from_millis(800),
        unless_blocked: true,
        ..message("ab", Duration::ZERO)
    };
    let typed = terminal.submit(waiting);
    shows(&terminal, "menu").await;
    // what the person presses in the menu meanwhile still reaches it
    terminal.input(b"2".to_vec(), Input::Person);
    assert_eq!(typed.await, Err(SubmitError::NeedsInput));
    let screen = shows(&terminal, "got:").await;
    assert!(screen.contains("got: 2"), "{screen}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_message_waits_for_the_person_unless_sent_anyway() {
    let (terminal, _dir) = terminal(&reader(2, ""));
    shows(&terminal, "ready").await;
    let idle_since = chrono::Utc::now().to_rfc3339();
    tokio::time::sleep(Duration::from_millis(20)).await;
    terminal.input(b"q".to_vec(), Input::Person);
    let since_idle = Submit {
        idle_since: Some(idle_since.clone()),
        ..message("x", Duration::ZERO)
    };
    assert_eq!(
        terminal.submit(since_idle.clone()).await,
        Err(SubmitError::UsedSinceIdle)
    );
    // input before the agent became idle does not count
    let earlier = Submit {
        idle_since: Some(chrono::Utc::now().to_rfc3339()),
        ..message("x", Duration::ZERO)
    };
    assert_eq!(terminal.submit(earlier).await, Ok(()));
    let screen = shows(&terminal, "got:").await;
    assert!(screen.contains("got: q x"), "{screen}");
    // and Send anyway overrides the guard
    let (terminal, _dir) = terminal_again();
    shows(&terminal, "ready").await;
    terminal.input(b"q".to_vec(), Input::Person);
    let anyway = Submit {
        anyway: true,
        ..since_idle
    };
    assert_eq!(terminal.submit(anyway).await, Ok(()));
}

fn terminal_again() -> (Terminal, tempfile::TempDir) {
    terminal(&reader(3, ""))
}
