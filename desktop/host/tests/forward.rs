//! The forwarder on a server: the `pinrail` command there reaches the core
//! through the link. A request crosses to the core and back; a hook's
//! report is answered at once and waits in the outbox until the core takes
//! it, also while no core is connected; and the rest answer 503 then.

use crate::common;

use std::io::{Read, Write};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use pinrail_host::client::Client;
use serde_json::{Value, json};

use common::{folders, serve};

/// Sends `body` to `path` of the forwarder at `url`, and returns the
/// status and the body of the response.
fn request(url: &str, method: &str, path: &str, body: &str) -> (u16, String) {
    let address = url.trim_start_matches("http://");
    let mut stream = std::net::TcpStream::connect(address).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nhost: {address}\r\nauthorization: Run t0k3n\r\n\
         content-type: application/json\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let status = response[9..12].parse().unwrap();
    let body = response
        .split_once("\r\n\r\n")
        .map(|(_, b)| b.to_string())
        .unwrap_or_default();
    (status, body)
}

/// The next `api` notification.
fn api(client: &mut Client) -> Value {
    loop {
        let message = client
            .notification(Duration::from_secs(10))
            .expect("an api notification");
        if message["method"] == "api" {
            return message["params"].clone();
        }
    }
}

fn decoded(request: &Value) -> String {
    String::from_utf8(BASE64.decode(request["body"].as_str().unwrap()).unwrap()).unwrap()
}

const REPORT: &str = "/api/v1/sessions/claude-code/s1/reports";

#[test]
fn a_request_from_the_server_crosses_to_the_core_and_back() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut core = Client::connect(&host.registration).unwrap();
    core.call("events.subscribe", json!({})).unwrap();
    let url = core.call("api.start", json!({})).unwrap()["url"]
        .as_str()
        .unwrap()
        .to_string();
    // the pinrail command there finds it in server.json
    let info: Value =
        serde_json::from_str(&std::fs::read_to_string(folders.data.join("server.json")).unwrap())
            .unwrap();
    assert_eq!(info["url"], url.as_str());

    let asking = {
        let url = url.clone();
        std::thread::spawn(move || request(&url, "POST", "/api/v1/reviews", r#"{"title":"t"}"#))
    };
    let sent = api(&mut core);
    let request = &sent["request"];
    assert_eq!(request["method"], "POST");
    assert_eq!(request["path"], "/api/v1/reviews");
    assert_eq!(decoded(request), r#"{"title":"t"}"#);
    assert!(
        request["headers"]
            .as_array()
            .unwrap()
            .contains(&json!(["authorization", "Run t0k3n"]))
    );
    core.call(
        "api.reply",
        json!({"id": sent["id"], "status": 201,
               "headers": [["content-type", "application/json"]],
               "body": BASE64.encode(r#"{"id":"r1"}"#)}),
    )
    .unwrap();
    assert_eq!(asking.join().unwrap(), (201, r#"{"id":"r1"}"#.to_string()));
}

#[test]
fn a_report_waits_in_the_outbox_until_the_core_takes_it() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut core = Client::connect(&host.registration).unwrap();
    core.call("events.subscribe", json!({})).unwrap();
    let url = core.call("api.start", json!({})).unwrap()["url"]
        .as_str()
        .unwrap()
        .to_string();

    // answered at once, and sent to the core
    let (status, _) = request(&url, "POST", REPORT, r#"{"event":"working"}"#);
    assert_eq!(status, 202);
    let sent = api(&mut core);
    let key = sent["key"].as_str().unwrap().to_string();
    assert_eq!(decoded(&sent["request"]), r#"{"event":"working"}"#);

    // the core goes away: the rest answer 503, once the host sees it gone,
    // and reports still answer at once
    drop(core);
    let (status, body) = request(&url, "POST", "/api/v1/reviews", "{}");
    assert_eq!(status, 503);
    assert!(body.contains("pinrail_unreachable"), "{body}");
    let (status, _) = request(&url, "POST", REPORT, r#"{"event":"idle"}"#);
    assert_eq!(status, 202);
    // a status answers at once too, as it cannot cross now
    let (status, body) = request(
        &url,
        "POST",
        "/api/v1/sessions/claude-code/s1/status",
        r#"{"text":"on it"}"#,
    );
    assert_eq!((status, body.as_str()), (202, r#"{"queued":true}"#));

    // a core that connects again finds them in order, and takes them
    let mut core = Client::connect(&host.registration).unwrap();
    let pending = core.call("api.pending", json!({})).unwrap()["requests"].clone();
    let bodies: Vec<String> = pending
        .as_array()
        .unwrap()
        .iter()
        .map(|e| decoded(&e["request"]))
        .collect();
    assert_eq!(
        bodies,
        [
            r#"{"event":"working"}"#,
            r#"{"event":"idle"}"#,
            r#"{"text":"on it"}"#
        ]
    );
    assert_eq!(pending[0]["key"], key.as_str());
    for entry in pending.as_array().unwrap() {
        core.call("api.done", json!({"key": entry["key"]})).unwrap();
    }
    let pending = core.call("api.pending", json!({})).unwrap();
    assert_eq!(pending["requests"], json!([]));
}

#[test]
fn a_restarted_host_s_forwarder_listens_on_the_same_address() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut core = Client::connect(&host.registration).unwrap();
    let url = core.call("api.start", json!({})).unwrap()["url"].clone();
    drop(core);
    drop(host);

    // the agents outlive the host, with this address in PINRAIL_URL
    let again = serve(&folders, &[]);
    let mut core = Client::connect(&again.registration).unwrap();
    let after = core.call("api.start", json!({})).unwrap()["url"].clone();
    assert_eq!(after, url);
    let (status, _) = request(after.as_str().unwrap(), "POST", REPORT, "{}");
    assert_eq!(status, 202);
}

#[test]
fn cores_that_start_the_forwarder_at_once_share_one_port() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let ready = std::sync::Arc::new(std::sync::Barrier::new(8));
    let starting: Vec<_> = (0..8)
        .map(|_| {
            let (registration, ready) = (host.registration.clone(), ready.clone());
            std::thread::spawn(move || {
                // observers, which leave each other connected
                let mut core = Client::observe(&registration).unwrap();
                ready.wait();
                core.call("api.start", json!({})).unwrap()["url"]
                    .as_str()
                    .unwrap()
                    .to_string()
            })
        })
        .collect();
    let urls: Vec<String> = starting.into_iter().map(|t| t.join().unwrap()).collect();
    assert!(urls.iter().all(|url| *url == urls[0]), "{urls:?}");
    // and the pinrail command there finds that one
    let info: Value =
        serde_json::from_str(&std::fs::read_to_string(folders.data.join("server.json")).unwrap())
            .unwrap();
    assert_eq!(info["url"], urls[0].as_str());
}

#[test]
fn a_request_to_a_computer_that_another_took_over_from_answers_503() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut first = Client::connect_as(&host.registration, "laptop").unwrap();
    first.call("events.subscribe", json!({})).unwrap();
    let url = first.call("api.start", json!({})).unwrap()["url"]
        .as_str()
        .unwrap()
        .to_string();
    let pairing = first
        .call("host.pair_code", json!({"address": "127.0.0.1"}))
        .unwrap();
    let asking = std::thread::spawn(move || {
        let started = std::time::Instant::now();
        let (status, _) = request(&url, "POST", "/api/v1/reviews", "{}");
        (status, started.elapsed())
    });
    api(&mut first);
    // the first computer still answers a call that waits for a device
    // when another takes the host over, so its connection stays open
    // while the other subscribes
    let _answering = std::thread::spawn(move || {
        first.call("host.pair_wait", json!({"pairing": pairing["pairing"]}))
    });
    std::thread::sleep(Duration::from_millis(300));
    let mut second = Client::take_over(&host.registration, "desktop").unwrap();
    second.call("events.subscribe", json!({})).unwrap();
    let (status, took) = asking.join().unwrap();
    assert_eq!(status, 503);
    assert!(took < Duration::from_secs(5), "{took:?}");
}

#[test]
fn a_report_set_aside_for_another_computer_holds_no_status_back() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut core = Client::connect_as(&host.registration, "laptop").unwrap();
    core.call("events.subscribe", json!({})).unwrap();
    let url = core.call("api.start", json!({})).unwrap()["url"]
        .as_str()
        .unwrap()
        .to_string();
    // a report of a run this core does not know, which it sets aside
    assert_eq!(request(&url, "POST", REPORT, "{}").0, 202);
    let entry = api(&mut core);
    core.call("api.defer", json!({"key": entry["key"]}))
        .unwrap();

    // a status is still answered by this core, not queued behind it
    let status = "/api/v1/sessions/claude-code/s1/status";
    let asking = {
        let url = url.clone();
        std::thread::spawn(move || request(&url, "POST", status, "{}"))
    };
    let live = api(&mut core);
    assert!(live.get("key").is_none(), "{live}");
    core.call(
        "api.reply",
        json!({"id": live["id"], "status": 200, "headers": [], "body": BASE64.encode("{}")}),
    )
    .unwrap();
    assert_eq!(asking.join().unwrap().0, 200);

    // the same computer connected again, as after a restart or on a
    // better route, is not sent it again
    drop(core);
    let mut core = Client::connect_as(&host.registration, "laptop").unwrap();
    core.call("events.subscribe", json!({})).unwrap();
    let pending = core.call("api.pending", json!({})).unwrap();
    assert_eq!(pending["requests"], json!([]), "{pending}");

    // the computer that takes the server over gets the report
    let mut other = Client::take_over(&host.registration, "desktop").unwrap();
    other.call("events.subscribe", json!({})).unwrap();
    let pending = other.call("api.pending", json!({})).unwrap();
    assert_eq!(pending["requests"][0]["key"], entry["key"]);
    // and statuses wait behind it again, in order
    assert_eq!(request(&url, "POST", status, "{}").0, 202);
}
