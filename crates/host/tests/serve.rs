//! `pinrail-host serve`, `status` and `stop`, run as the core and a person
//! run them: the registration, the lock, the `hello`, one controller at a
//! time, and the ways the host stops.

use crate::common;

use std::io::Write;
use std::time::Duration;

use common::{exits_within, folders, free_port, registration_path, run, serve};

use pinrail_host::client::{CallError, Client};
use pinrail_host::frame::{self, Frame, kind};
use pinrail_host::net;
use pinrail_host::registration::Registration;
use serde_json::json;

#[test]
fn the_host_registers_itself_and_answers_a_controller() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let registration = &host.registration;
    assert_eq!(registration.boot_id, pinrail_host::boot_id().unwrap());
    assert_eq!(registration.secret.len(), 64);
    // the socket's folder is in the runtime folder and closed to others
    #[cfg(unix)]
    {
        assert!(registration.socket.starts_with(&folders.runtime));
        assert!(registration.socket.ends_with("host.sock"));
        use std::os::unix::fs::PermissionsExt;
        let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode(registration.socket.parent().unwrap()), 0o700);
        assert_eq!(mode(&registration.socket), 0o600);
        assert_eq!(mode(&registration_path(&folders)), 0o600);
    }
    // a pipe named for the data folder; that only this user opens it, and
    // the registration, is tested with `net` and `paths`
    #[cfg(windows)]
    {
        let pipe = registration.socket.to_string_lossy();
        assert!(pipe.starts_with(r"\\.\pipe\pinrail-host-"), "{pipe}");
        assert!(pipe.ends_with(".host.sock"), "{pipe}");
        assert!(registration_path(&folders).is_file());
    }

    let mut client = Client::connect(registration).unwrap();
    assert_eq!(client.hello["generation"], 1);
    assert_eq!(client.hello["boot_id"], registration.boot_id.as_str());
    assert_eq!(client.hello["instance"].as_str().unwrap().len(), 16);
    let info = client.call("host.info", json!({})).unwrap();
    assert_eq!(info["terminals"], 0);
    assert_eq!(info["version"], env!("CARGO_PKG_VERSION"));
    let unknown = client.call("terminal.dance", json!({})).unwrap_err();
    assert!(matches!(unknown, CallError::Rpc(e) if e["data"]["code"] == "unsupported"));
}

#[test]
fn a_connection_without_the_secret_is_closed() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let wrong = Registration {
        secret: "0".repeat(64),
        ..host.registration.clone()
    };
    assert!(matches!(
        Client::connect(&wrong),
        Err(CallError::Closed(None))
    ));
    // so is one whose first frame is not hello
    let mut stream = net::connect(&host.registration.socket).unwrap();
    let info = json!({"jsonrpc": "2.0", "id": 1, "method": "host.info"});
    frame::write_blocking(&mut stream, &Frame::json(&info)).unwrap();
    assert_eq!(frame::read_blocking(&mut stream).unwrap(), None);
}

#[test]
fn a_frame_over_the_limit_closes_the_connection() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut stream = net::connect(&host.registration.socket).unwrap();
    let mut header = vec![0, 0, 0, 0, kind::DATA];
    header.extend(((frame::MAX_PAYLOAD + 1) as u32).to_le_bytes());
    stream.write_all(&header).unwrap();
    assert_eq!(frame::read_blocking(&mut stream).unwrap(), None);
}

#[test]
fn a_second_controller_replaces_the_first() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let first = Client::connect_as(&host.registration, "laptop").unwrap();
    let mut second = Client::connect(&host.registration).unwrap();
    // one that names no link, as an upgrade's, is not another computer
    assert_eq!(first.wait_closed(), Some(json!({"reason": "replaced"})));
    assert!(second.call("host.info", json!({})).is_ok());

    // another computer's link is refused while this one is connected
    drop(second);
    let _first = Client::connect_as(&host.registration, "laptop").unwrap();
    match Client::connect_as(&host.registration, "desktop") {
        Err(pinrail_host::client::CallError::Rpc(error)) => {
            assert_eq!(error["data"]["code"], "in_use", "{error}");
        }
        Err(other) => panic!("{other}"),
        Ok(_) => panic!("another computer's link took the host"),
    }
}

/// Says hello as the apps up to 0.8.1 do, which name no link, and gives the
/// host's answer, or none when it closed the connection without one.
fn older_app(host: &common::Host) -> (net::Stream, Option<serde_json::Value>) {
    let mut stream = net::connect(&host.registration.socket).unwrap();
    let hello = json!({"jsonrpc": "2.0", "id": 0, "method": "hello", "params": {
        "secret": host.registration.secret, "client": "pinrail-core/0.8.1",
        "generation": pinrail_host::GENERATION, "features": []}});
    frame::write_blocking(&mut stream, &Frame::json(&hello)).unwrap();
    let answer = frame::read_blocking(&mut stream).unwrap();
    let answer = answer.map(|frame| serde_json::from_slice(&frame.payload).unwrap());
    (stream, answer)
}

#[test]
fn an_older_app_leaves_another_computers_link_connected() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut laptop = Client::connect_as(&host.registration, "laptop").unwrap();
    // closed without an answer: an answer other than a hello's stops those
    // apps from trying again
    assert_eq!(older_app(&host).1, None);
    assert!(laptop.call("host.info", json!({})).is_ok());

    // it gets the host once the other computer has left
    drop(laptop);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    let answer = loop {
        let (_stream, answer) = older_app(&host);
        if answer.is_some() || std::time::Instant::now() > deadline {
            break answer;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    };
    assert!(answer.unwrap()["result"].is_object());
}

#[test]
fn an_older_app_keeps_the_host_until_another_computer_takes_it_over() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let (_older, answer) = older_app(&host);
    assert!(answer.unwrap()["result"].is_object());
    match Client::connect_as(&host.registration, "laptop") {
        Err(CallError::Rpc(error)) => assert_eq!(error["data"]["code"], "in_use", "{error}"),
        Err(other) => panic!("{other}"),
        Ok(_) => panic!("another computer's link took the host"),
    }
    let mut laptop = Client::take_over(&host.registration, "laptop").unwrap();
    assert_eq!(older_app(&host).1, None);
    assert!(laptop.call("host.info", json!({})).is_ok());
}

#[test]
fn an_older_app_that_connects_again_replaces_its_own_connection() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let (_first, _) = older_app(&host);
    let (_second, answer) = older_app(&host);
    assert!(answer.unwrap()["result"].is_object());
}

#[test]
fn an_app_of_another_generation_taking_over_leaves_the_controller_connected() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut first = Client::connect_as(&host.registration, "laptop").unwrap();
    let mut stream = net::connect(&host.registration.socket).unwrap();
    let hello = json!({"jsonrpc": "2.0", "id": 0, "method": "hello", "params": {
        "secret": host.registration.secret, "link": "older-app",
        "generation": pinrail_host::GENERATION + 1, "take_over": true}});
    frame::write_blocking(&mut stream, &Frame::json(&hello)).unwrap();
    let reply = frame::read_blocking(&mut stream).unwrap().unwrap();
    let reply: serde_json::Value = serde_json::from_slice(&reply.payload).unwrap();
    assert_eq!(
        reply["result"]["generation"],
        pinrail_host::GENERATION,
        "{reply}"
    );
    // the app learns that it cannot work with this host, and leaves it
    drop(stream);
    assert!(first.call("host.info", json!({})).is_ok());
}

#[test]
fn status_leaves_the_controller_connected() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut controller = Client::connect(&host.registration).unwrap();
    let output = run(&folders, &["status"]);
    assert!(output.status.success(), "{output:?}");
    assert!(controller.call("host.info", json!({})).is_ok());
}

#[test]
fn only_one_host_runs_for_a_data_folder() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let output = run(&folders, &["serve"]);
    assert!(!output.status.success());
    let message = String::from_utf8_lossy(&output.stderr);
    assert!(
        message.contains(&format!(
            "another host is running (process {})",
            host.child.id()
        )),
        "{message}"
    );
    // the running host's registration is untouched
    assert_eq!(
        Registration::read(&registration_path(&folders)),
        Some(host.registration.clone())
    );
}

#[test]
fn status_prints_the_registration_without_the_secret() {
    let folders = folders();
    let output = run(&folders, &["status"]);
    assert_eq!(output.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).trim(),
        r#"{"running":false}"#
    );

    let host = serve(&folders, &[]);
    let output = run(&folders, &["status"]);
    assert!(output.status.success());
    let status: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(status["running"], true);
    assert_eq!(status["pid"], host.child.id());
    assert_eq!(status["terminals"], 0);
    assert!(status.get("secret").is_none());
}

/// A client that still holds a connection to a host that stopped, as a
/// core holds one until it reads the end: on Windows a pipe lasts as long
/// as any handle to it, and the next host still listens on its name.
#[test]
fn the_next_host_starts_while_a_client_of_the_last_one_holds_on() {
    let folders = folders();
    let mut host = serve(&folders, &[]);
    let held = pinrail_host::net::connect(&host.registration.socket).unwrap();
    assert!(run(&folders, &["stop"]).status.success());
    assert!(exits_within(&mut host, Duration::from_secs(5)));
    let _next = serve(&folders, &[]);
    drop(held);
}

/// Windows names the person and their folder in USERNAME and USERPROFILE;
/// HOME and USER are Git Bash's.
#[cfg(windows)]
#[test]
fn the_host_names_its_user_and_home_on_windows() {
    let folders = folders();
    let mut serve = common::command(&folders, &["serve"]);
    serve.env_remove("HOME").env_remove("USER");
    let host = common::started(serve, &folders);
    let client = Client::connect(&host.registration).unwrap();
    assert_eq!(client.hello["user"], std::env::var("USERNAME").unwrap());
    assert_eq!(client.hello["home"], std::env::var("USERPROFILE").unwrap());
}

#[test]
fn stop_ends_the_host_and_removes_its_registration_and_socket() {
    let folders = folders();
    let mut host = serve(&folders, &[]);
    let output = run(&folders, &["stop"]);
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(exits_within(&mut host, Duration::from_secs(5)));
    assert!(!registration_path(&folders).exists());
    assert!(!host.registration.socket.exists());
    let log = std::fs::read_to_string(folders.data.join("host/host.log")).unwrap();
    assert!(log.contains("stopped: host.stop"), "{log}");
    // and the next host can start
    let _next = serve(&folders, &[]);
}

#[test]
fn a_stop_is_kept_when_its_connection_closes_before_the_host_notes_it() {
    let folders = folders();
    let mut host = serve(&folders, &[]);
    let mut stream = net::connect(&host.registration.socket).unwrap();
    let hello = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "hello",
        "params": {
            "secret": host.registration.secret,
            "client": "test",
            "generation": pinrail_host::GENERATION,
            "features": [],
        },
    });
    frame::write_blocking(&mut stream, &Frame::json(&hello)).unwrap();
    assert!(frame::read_blocking(&mut stream).unwrap().is_some());
    // the controller asks the host to stop and closes its side at once,
    // so the host reads the end of the connection right after the call
    let stop = json!({"jsonrpc": "2.0", "id": 2, "method": "host.stop", "params": {}});
    frame::write_blocking(&mut stream, &Frame::json(&stop)).unwrap();
    #[cfg(unix)]
    stream.shutdown(std::net::Shutdown::Write).unwrap();
    // a pipe has no half to close: the client lets go of all of it, and
    // what it wrote stays for the host to read
    #[cfg(windows)]
    drop(stream);
    assert!(exits_within(&mut host, Duration::from_secs(5)));
    let log = std::fs::read_to_string(folders.data.join("host/host.log")).unwrap();
    assert!(log.contains("stopped: host.stop"), "{log}");
}

#[test]
fn a_host_with_no_controller_exits_when_idle() {
    let folders = folders();
    let mut host = serve(&folders, &["--idle-exit", "1"]);
    assert!(exits_within(&mut host, Duration::from_secs(5)));
    assert!(!registration_path(&folders).exists());
}

#[test]
fn a_host_that_listens_for_direct_connections_does_not_exit_when_idle() {
    let folders = folders();
    let mut host = serve(&folders, &["--idle-exit", "1"]);
    let port = free_port();
    Client::observe(&host.registration)
        .unwrap()
        .call(
            "host.direct",
            json!({"addresses": ["127.0.0.1"], "port": port}),
        )
        .unwrap();
    assert!(!exits_within(&mut host, Duration::from_secs(3)));
    // with direct connections off, it is idle again
    Client::observe(&host.registration)
        .unwrap()
        .call("host.direct", json!({"addresses": []}))
        .unwrap();
    assert!(exits_within(&mut host, Duration::from_secs(5)));
}

#[test]
fn a_pairing_by_code_keeps_the_host_from_idling() {
    let folders = folders();
    let mut host = serve(&folders, &["--idle-exit", "1"]);
    // pair-code observes, and its listener is not kept until a device pairs
    let mut pairing = Client::observe(&host.registration).unwrap();
    pairing
        .call("host.pair_code", json!({"address": "127.0.0.1"}))
        .unwrap();
    assert!(!exits_within(&mut host, Duration::from_secs(3)));
    // once the pairing ends with pair-code, it is idle again
    drop(pairing);
    assert!(exits_within(&mut host, Duration::from_secs(5)));
}

#[test]
fn a_controller_keeps_the_host_from_idling() {
    let folders = folders();
    let mut host = serve(&folders, &["--idle-exit", "1"]);
    let mut client = Client::connect(&host.registration).unwrap();
    assert!(!exits_within(&mut host, Duration::from_secs(2)));
    assert!(client.call("host.info", json!({})).is_ok());
    drop(client);
    assert!(exits_within(&mut host, Duration::from_secs(5)));
}

#[test]
fn a_registration_from_another_boot_is_not_adopted() {
    let folders = folders();
    let host = serve(&folders, &[]);
    // the same live host, recorded as if before a restart
    let stale = Registration {
        boot_id: "a-boot-before-this-one".to_string(),
        ..host.registration.clone()
    };
    stale.write(&registration_path(&folders)).unwrap();
    let output = run(&folders, &["status"]);
    assert_eq!(output.status.code(), Some(1));
}

#[test]
fn an_address_listed_twice_is_refused_and_the_host_goes_on() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let port = free_port();
    let mut client = Client::observe(&host.registration).unwrap();
    client
        .call(
            "host.direct",
            json!({"addresses": ["127.0.0.1"], "port": port}),
        )
        .unwrap();
    // the address it listens on, twice
    let twice = client.call(
        "host.direct",
        json!({"addresses": ["127.0.0.1", "127.0.0.1"], "port": port}),
    );
    assert!(twice.is_err(), "{twice:?}");
    // the settings can still change
    let off = client
        .call("host.direct", json!({"addresses": []}))
        .unwrap();
    assert!(off["direct"].is_null(), "{off}");
}

/// Keeps `settings` as the direct addresses of the host of `folders`, as a
/// host that listened on them before would have.
fn keep_direct(folders: &common::Folders, settings: serde_json::Value) {
    let dir = folders.data.join("host");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("direct.json"), settings.to_string()).unwrap();
}

/// A port no one listens on, for now.
#[test]
fn a_kept_address_the_machine_lacks_leaves_the_others_listening() {
    let folders = folders();
    let port = free_port();
    // 192.0.2.1 is kept for documentation, so no machine has it
    keep_direct(
        &folders,
        json!({"addresses": ["127.0.0.1", "192.0.2.1"], "port": port}),
    );
    let mut host = serve(&folders, &["--idle-exit", "1"]);
    let status = Client::observe(&host.registration)
        .unwrap()
        .call("machine.addresses", json!({}))
        .unwrap();
    assert_eq!(
        status["listening"],
        json!([format!("127.0.0.1:{port}")]),
        "{status}"
    );
    let unavailable = &status["unavailable"];
    assert_eq!(
        unavailable[0]["address"],
        format!("192.0.2.1:{port}"),
        "{status}"
    );
    assert!(unavailable[0]["error"].is_string(), "{status}");
    assert!(std::net::TcpStream::connect(("127.0.0.1", port)).is_ok());
    assert!(!exits_within(&mut host, Duration::from_secs(3)));
}

#[test]
fn a_kept_address_that_cannot_be_listened_on_at_start_is_retried() {
    let folders = folders();
    let taken = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = taken.local_addr().unwrap().port();
    keep_direct(&folders, json!({"addresses": ["127.0.0.1"], "port": port}));
    let mut host = serve(&folders, &["--idle-exit", "1"]);
    let mut client = Client::observe(&host.registration).unwrap();
    let status = client.call("machine.addresses", json!({})).unwrap();
    assert_eq!(status["listening"], json!([]), "{status}");
    // with nothing to listen on yet, the host still waits for its address
    assert!(!exits_within(&mut host, Duration::from_secs(2)));
    drop(taken);
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    loop {
        let status = client.call("machine.addresses", json!({})).unwrap();
        if status["listening"] == json!([format!("127.0.0.1:{port}")]) {
            assert_eq!(status["unavailable"], json!([]), "{status}");
            break;
        }
        assert!(std::time::Instant::now() < deadline, "{status}");
        std::thread::sleep(Duration::from_millis(200));
    }
}

#[test]
fn a_new_address_is_listened_on_beside_a_kept_one_the_machine_lacks() {
    let folders = folders();
    let port = free_port();
    keep_direct(&folders, json!({"addresses": ["192.0.2.1"], "port": port}));
    let host = serve(&folders, &[]);
    let mut client = Client::observe(&host.registration).unwrap();
    let code = client
        .call("host.pair_code", json!({"address": "127.0.0.1"}))
        .unwrap();
    assert_eq!(code["address"], format!("127.0.0.1:{port}"), "{code}");
    // a new address that cannot be listened on is refused
    let refused = client.call(
        "host.direct",
        json!({"addresses": ["192.0.2.1", "127.0.0.1", "192.0.2.2"], "port": port}),
    );
    assert!(refused.is_err(), "{refused:?}");
    let status = client.call("machine.addresses", json!({})).unwrap();
    assert_eq!(
        status["listening"],
        json!([format!("127.0.0.1:{port}")]),
        "{status}"
    );
    // the code's address is kept only once a device pairs
    assert_eq!(
        status["direct"]["addresses"],
        json!(["192.0.2.1"]),
        "{status}"
    );
}

/// Whether the host closed `stream` within `within`, rather than waiting
/// for it to say something.
fn closed_within(stream: &mut std::net::TcpStream, within: Duration) -> bool {
    use std::io::Read;
    stream.set_read_timeout(Some(within)).unwrap();
    match stream.read(&mut [0u8; 64]) {
        Ok(0) => true,
        Err(e) => !matches!(
            e.kind(),
            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
        ),
        Ok(_) => false,
    }
}

#[test]
fn a_source_with_handshakes_in_progress_up_to_its_limit_is_refused_another() {
    let folders = folders();
    let port = free_port();
    keep_direct(&folders, json!({"addresses": ["127.0.0.1"], "port": port}));
    let host = serve(&folders, &[]);
    // the host registers before it listens, and answers once it does
    let status = Client::observe(&host.registration)
        .unwrap()
        .call("machine.addresses", json!({}))
        .unwrap();
    assert_eq!(
        status["listening"],
        json!([format!("127.0.0.1:{port}")]),
        "{status}"
    );
    let connect = || std::net::TcpStream::connect(("127.0.0.1", port)).unwrap();
    // four that never start their handshake, as many as one source may
    // have in progress
    let mut silent: Vec<_> = (0..4).map(|_| connect()).collect();
    let mut fifth = connect();
    assert!(closed_within(&mut fifth, Duration::from_secs(3)));
    for stream in &mut silent {
        assert!(!closed_within(stream, Duration::from_millis(200)));
    }
    // once they end, the source may start another
    drop(silent);
    std::thread::sleep(Duration::from_millis(1_200));
    let mut next = connect();
    assert!(!closed_within(&mut next, Duration::from_secs(1)));
}
