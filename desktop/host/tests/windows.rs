//! Terminals on Windows, through a real host and holder: a program runs on
//! a pseudo console, its output and exit come back, what is typed reaches
//! it, Ctrl+C and a stop end it, the program in front is reported, and a
//! host that is killed ends no program: the next one takes it back.
#![cfg(windows)]

use crate::common;

use std::time::{Duration, Instant};

use pinrail_host::client::Client;
use serde_json::{Value, json};

use common::{Host, folders, serve};

fn connect(host: &Host) -> Client {
    Client::connect(&host.registration).unwrap()
}

/// Spawns `argv` in `cwd`, with the host's environment.
fn spawn(client: &mut Client, argv: &[&str], cwd: &std::path::Path) -> (String, u64) {
    let spawned = client
        .call(
            "terminal.spawn",
            json!({"argv": argv, "cwd": cwd, "cols": 80, "rows": 24,
                   "env": {}, "env_base": "host", "labels": {"run": "run_1"}}),
        )
        .unwrap();
    (
        spawned["terminal"].as_str().unwrap().to_string(),
        spawned["pid"].as_u64().unwrap(),
    )
}

fn text(client: &mut Client, terminal: &str, lines: u64) -> String {
    client
        .call(
            "terminal.text",
            json!({"terminal": terminal, "lines": lines}),
        )
        .unwrap()["text"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

fn wait_for(client: &mut Client, terminal: &str, wanted: &str) -> String {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let screen = text(client, terminal, 100);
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

/// The terminal's entry once it has ended.
fn ended(client: &mut Client, terminal: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(entry) = listed(client)
            .into_iter()
            .find(|t| t["terminal"] == terminal)
            .filter(|t| t.get("ended_at").is_some())
        {
            return entry;
        }
        assert!(Instant::now() < deadline, "the terminal did not end");
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn submit(client: &mut Client, terminal: &str, line: &str) {
    client
        .call(
            "terminal.submit",
            json!({"terminal": terminal, "text": line, "bracketed": false, "anyway": true}),
        )
        .unwrap();
}

#[test]
fn a_program_runs_on_a_pseudo_console_and_its_last_screen_and_exit_are_kept() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = connect(&host);
    let (id, pid) = spawn(
        &mut client,
        &[
            "cmd",
            "/d",
            "/c",
            "echo id=%PINRAIL_TERMINAL_ID%& echo term=%TERM%& exit 4",
        ],
        &folders.runtime,
    );
    assert!(pid > 0);
    let entry = ended(&mut client, &id);
    assert_eq!(entry["exit"], json!({"code": 4}));
    let screen = text(&mut client, &id, 0);
    assert!(screen.contains(&format!("id={id}")), "{screen}");
    assert!(screen.contains("term=xterm-256color"), "{screen}");
}

#[test]
fn the_exit_never_overtakes_the_program_s_last_output() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = connect(&host);
    let (id, _) = spawn(
        &mut client,
        &[
            "cmd",
            "/d",
            "/c",
            "for /L %i in (1,1,3000) do @echo line %i",
        ],
        &folders.runtime,
    );
    assert_eq!(ended(&mut client, &id)["exit"], json!({"code": 0}));
    assert!(text(&mut client, &id, 0).contains("line 3000"));
    assert!(text(&mut client, &id, 100).contains("line 2950"));
}

#[test]
fn what_is_typed_reaches_the_program_and_ctrl_c_interrupts_it() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = connect(&host);
    let (id, pid) = spawn(&mut client, &["cmd", "/d", "/q"], &folders.runtime);
    submit(&mut client, &id, "echo typed-%TERM%");
    wait_for(&mut client, &id, "typed-xterm-256color");
    // a program that runs until it is interrupted
    submit(&mut client, &id, "ping -t 127.0.0.1");
    wait_for(&mut client, &id, "TTL=");
    let ping = child_of(pid as u32);
    client
        .call("terminal.signal", json!({"terminal": id, "signal": "INT"}))
        .unwrap();
    // ping ends when it is interrupted, and cmd goes on. What ping prints
    // then is no sign of it: Windows words it in the person's language.
    let deadline = Instant::now() + Duration::from_secs(20);
    while pinrail_runtime::process::process(ping).is_some() {
        assert!(Instant::now() < deadline, "the interrupt did not end ping");
        std::thread::sleep(Duration::from_millis(50));
    }
    submit(&mut client, &id, "echo after-%TERM%");
    wait_for(&mut client, &id, "after-xterm-256color");
    client
        .call("terminal.stop", json!({"terminal": id}))
        .unwrap();
    ended(&mut client, &id);
}

/// Typing into a program that never reads, as an agent busy with a task:
/// the input waits in the console, and the host goes on answering, Ctrl+C
/// included.
#[test]
fn the_host_answers_while_a_program_leaves_what_is_typed_unread() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = connect(&host);
    let (id, _) = spawn(
        &mut client,
        &["ping", "-n", "60", "127.0.0.1"],
        &folders.runtime,
    );
    wait_for(&mut client, &id, "TTL=");
    // 1 MB, in pieces a frame carries
    for _ in 0..16 {
        client
            .call(
                "terminal.submit",
                json!({"terminal": id, "text": "x".repeat(64 << 10), "bracketed": false,
                       "anyway": true, "startup_quiet_ms": 0, "settle_ms": 0}),
            )
            .unwrap();
    }
    let registration = host.registration.clone();
    let asked = std::thread::spawn(move || {
        let mut other = Client::connect(&registration).unwrap();
        other
            .call("terminal.signal", json!({"terminal": id, "signal": "INT"}))
            .unwrap();
        other.call("host.info", json!({})).unwrap()
    });
    let deadline = Instant::now() + Duration::from_secs(10);
    while !asked.is_finished() {
        assert!(Instant::now() < deadline, "the host stopped answering");
        std::thread::sleep(Duration::from_millis(50));
    }
    asked.join().unwrap();
}

/// A batch file, as npm installs an agent, run through cmd on a pseudo
/// console: each argument reaches it as it was given, whatever cmd would
/// read in it, and a folder with a space in its name is no trouble.
#[test]
fn a_batch_file_gets_its_arguments_as_given() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = connect(&host);
    let folder = folders.runtime.join("with space");
    std::fs::create_dir_all(&folder).unwrap();
    let script = folder.join("args.cmd");
    // each argument in brackets, read with delayed expansion, so that
    // nothing in it is parsed again
    std::fs::write(
        &script,
        "@echo off\r\nsetlocal EnableDelayedExpansion\r\n:next\r\n\
         if [%1]==[] goto :eof\r\nset \"arg=%~1\"\r\necho [!arg!]\r\nshift\r\ngoto next\r\n",
    )
    .unwrap();
    let script = script.display().to_string();
    let (id, _) = spawn(
        &mut client,
        &[
            &script,
            "two words",
            "a&b|c",
            "100%PATH%",
            "x^y",
            "<in>",
            "end",
        ],
        &folders.runtime,
    );
    let screen = wait_for(&mut client, &id, "[end]");
    for expected in ["[two words]", "[a&b|c]", "[100%PATH%]", "[x^y]", "[<in>]"] {
        assert!(screen.contains(expected), "no {expected} in {screen:?}");
    }
}

#[test]
fn a_stop_ends_a_program_and_everything_it_started() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = connect(&host);
    let (id, pid) = spawn(
        &mut client,
        &["cmd", "/d", "/c", "ping -n 600 127.0.0.1"],
        &folders.runtime,
    );
    wait_for(&mut client, &id, "TTL=");
    let child = child_of(pid as u32);
    client
        .call("terminal.stop", json!({"terminal": id, "grace_ms": 1000}))
        .unwrap();
    let entry = ended(&mut client, &id);
    assert!(entry["exit"].is_object(), "{entry}");
    let deadline = Instant::now() + Duration::from_secs(10);
    while pinrail_runtime::process::process(child).is_some() {
        assert!(Instant::now() < deadline, "ping outlived its terminal");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The ping that the cmd `pid` started.
fn child_of(pid: u32) -> u32 {
    (0..50)
        .find_map(|_| {
            std::thread::sleep(Duration::from_millis(50));
            running_child_of(pid)
        })
        .expect("ping runs under cmd")
}

/// The ping whose parent is `pid`.
fn running_child_of(pid: u32) -> Option<u32> {
    common::processes()
        .into_iter()
        .find(|process| process.parent == pid && process.name == "ping")
        .map(|process| process.pid)
}

#[test]
fn the_program_in_front_of_a_shell_is_reported() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = connect(&host);
    client.call("events.subscribe", json!({})).unwrap();
    let cwd = folders.runtime.canonicalize().unwrap();
    let (id, _) = spawn(&mut client, &["cmd", "/d", "/q"], &cwd);
    submit(&mut client, &id, "ping -n 30 127.0.0.1");
    let deadline = Instant::now() + Duration::from_secs(15);
    let mut seen: Vec<Value> = Vec::new();
    while Instant::now() < deadline && seen.last().is_none_or(|l| l["name"] != "ping") {
        if let Some(message) = client.notification(Duration::from_millis(200))
            && message["method"] == "foreground"
            && message["params"]["terminal"] == id.as_str()
        {
            seen.push(message["params"].clone());
        }
    }
    let last = seen.last().expect("a foreground event");
    assert_eq!(last["name"], "ping", "{seen:?}");
    assert_eq!(
        last["args"],
        json!(["ping", "-n", "30", "127.0.0.1"]),
        "{seen:?}"
    );
    assert_eq!(
        std::path::Path::new(last["cwd"].as_str().unwrap())
            .canonicalize()
            .unwrap(),
        cwd
    );
    client
        .call("terminal.stop", json!({"terminal": id}))
        .unwrap();
}

#[test]
fn a_new_host_adopts_the_programs_of_a_host_that_was_killed() {
    let folders = folders();
    let mut first = serve(&folders, &[]);
    let mut client = connect(&first);
    let (id, pid) = spawn(&mut client, &["cmd", "/d", "/q"], &folders.runtime);
    submit(&mut client, &id, "echo ready");
    wait_for(&mut client, &id, "ready");

    // the host dies without a word
    let _ = first.child.kill();
    let _ = first.child.wait();
    drop(client);
    let holders = first.holders.clone();
    let _holders = common::KillsHolders(first.holders.clone());
    first.holders = folders.data.join("none");
    drop(first);

    let second = serve(&folders, &[]);
    let mut client = connect(&second);
    let terminals = listed(&mut client);
    assert_eq!(terminals.len(), 1, "{terminals:?}");
    assert_eq!(terminals[0]["terminal"], id.as_str());
    assert_eq!(terminals[0]["pid"], pid);
    // the screen, rebuilt from the output ring
    wait_for(&mut client, &id, "ready");
    // the program still reads what is typed, and the host what it writes:
    // the name of the terminal, which only cmd puts in place of %TERM%,
    // where the console shows the line as it was typed
    submit(&mut client, &id, "echo got-%TERM%");
    wait_for(&mut client, &id, "got-xterm-256color");
    assert_eq!(second.holders, holders);
    client
        .call("terminal.stop", json!({"terminal": id}))
        .unwrap();
    ended(&mut client, &id);
}

/// Starts the shell `argv`, types `command`, which moves it to the folder
/// `it's [here]`, and waits until the host reports that folder and the
/// shell, not another program, in front.
fn follows_its_folder(argv: &[&str], command: &str) {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = connect(&host);
    let start = folders.runtime.canonicalize().unwrap();
    let to = start.join("it's [here]");
    std::fs::create_dir(&to).unwrap();
    let (id, pid) = spawn(&mut client, argv, &start);
    submit(&mut client, &id, command);
    let deadline = Instant::now() + common::within(10);
    loop {
        let entry = listed(&mut client)
            .into_iter()
            .find(|t| t["terminal"] == id.as_str())
            .unwrap();
        let front = &entry["foreground"];
        let cwd = std::path::Path::new(front["cwd"].as_str().unwrap_or_default());
        if front["pid"] == pid && cwd.canonicalize().is_ok_and(|cwd| cwd == to) {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "{front}\n{}",
            text(&mut client, &id, 50)
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    client
        .call("terminal.stop", json!({"terminal": id}))
        .unwrap();
}

/// Starts PowerShell as a new terminal does, and moves it.
fn powershell_follows_its_folder(shell: &str) {
    let argv = pinrail_host::probe::powershell_argv(shell.to_string());
    let argv: Vec<&str> = argv.iter().map(String::as_str).collect();
    follows_its_folder(&argv, r#"Set-Location -LiteralPath "it's [here]""#);
}

#[test]
fn the_folder_of_windows_powershell_is_reported_when_it_moves() {
    powershell_follows_its_folder("powershell.exe");
}

#[test]
fn the_folder_of_powershell_7_is_reported_when_it_moves() {
    let path = std::env::var("PATH").unwrap_or_default();
    let Some(pwsh) = std::env::split_paths(&path)
        .map(|dir| dir.join("pwsh.exe"))
        .find(|pwsh| pwsh.symlink_metadata().is_ok())
    else {
        eprintln!("skipped: PowerShell 7 is not installed");
        return;
    };
    powershell_follows_its_folder(pwsh.to_str().unwrap());
}

#[test]
fn the_folder_of_cmd_is_reported_when_it_moves() {
    follows_its_folder(&["cmd", "/d", "/q"], r#"cd "it's [here]""#);
}

/// The prompt is the one a profile sets, which runs before the command that
/// PowerShell is started with. It still sees whether the last command failed.
#[test]
fn powershell_keeps_the_prompt_of_the_person_s_profile() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut client = connect(&host);
    let mut argv = pinrail_host::probe::powershell_argv("powershell.exe".to_string());
    let profile = "function prompt { 'mine ' + $? + ' ' + $LASTEXITCODE + '> ' }; ";
    argv.last_mut().unwrap().insert_str(0, profile);
    let argv: Vec<&str> = argv.iter().map(String::as_str).collect();
    let (id, _) = spawn(&mut client, &argv, &folders.runtime);
    wait_for(&mut client, &id, "mine True");
    submit(&mut client, &id, "cmd /c exit 3");
    wait_for(&mut client, &id, "mine False 3>");
    // a location that is no folder leaves no error behind
    submit(&mut client, &id, r"$Error.Clear(); Set-Location HKLM:\");
    submit(&mut client, &id, "'errors: ' + $Error.Count");
    wait_for(&mut client, &id, "errors: 0");
    client
        .call("terminal.stop", json!({"terminal": id}))
        .unwrap();
}
