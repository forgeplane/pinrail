//! `pinrail-host pair-code`, run as a person runs it on the machine, with a
//! device on the other side that pairs with the link it prints.

use crate::common;

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Stdio};
use std::sync::mpsc;

use common::{Folders, command, folders, free_port, serve};
use pinrail_channel::Keys;
use pinrail_host::frame::{Frame, FrameReader};
use pinrail_host::pairing::{self, Link};
use pinrail_host::paths::Paths;
use serde_json::{Value, json};
use tokio::net::TcpStream;

/// A free port on the loopback address.
/// A running `pair-code`, and the lines it prints.
struct PairCode {
    child: Child,
    input: ChildStdin,
    lines: mpsc::Receiver<String>,
}

impl Drop for PairCode {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl PairCode {
    fn start(folders: &Folders, port: u16) -> Self {
        let mut child = command(
            folders,
            &[
                "pair-code",
                "--address",
                "127.0.0.1",
                "--port",
                &port.to_string(),
            ],
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
        let input = child.stdin.take().unwrap();
        let output = BufReader::new(child.stdout.take().unwrap());
        let (send, lines) = mpsc::channel();
        std::thread::spawn(move || {
            for line in output.lines().map_while(Result::ok) {
                let _ = send.send(line);
            }
        });
        Self {
            child,
            input,
            lines,
        }
    }

    /// The first line printed that contains `wanted`.
    fn line_with(&self, wanted: &str) -> String {
        loop {
            let line = self
                .lines
                .recv_timeout(common::within(15))
                .unwrap_or_else(|_| panic!("no line with {wanted:?}"));
            if line.contains(wanted) {
                return line;
            }
        }
    }

    fn exit_code(&mut self) -> Option<i32> {
        self.child.wait().unwrap().code()
    }
}

type Answers = FrameReader<pinrail_channel::Reader<tokio::net::tcp::OwnedReadHalf>>;
type Asking = pinrail_channel::Writer<tokio::net::tcp::OwnedWriteHalf>;

/// Asks the host at `link` to pair `device` as `name`, and gives the code
/// the device shows, the stream on which the host answers, and the
/// device's side of the channel, to hold until then.
async fn ask_to_pair(link: &Link, device: &Keys, name: &str) -> (String, Answers, Asking) {
    let stream = TcpStream::connect(link.address).await.unwrap();
    let (reader, writer) = stream.into_split();
    let mut channel =
        pinrail_channel::connect_to_pair(reader, writer, device, &link.host, &link.secret)
            .await
            .unwrap();
    pinrail_host::frame::write(&mut channel.writer, &Frame::json(&json!({ "name": name })))
        .await
        .unwrap();
    (
        pinrail_channel::pairing_code(&channel.handshake_hash),
        FrameReader::new(channel.reader),
        channel.writer,
    )
}

async fn answer(reader: &mut Answers) -> Value {
    let frame = tokio::time::timeout(common::within(15), reader.next())
        .await
        .expect("an answer in time")
        .unwrap()
        .expect("an answer");
    serde_json::from_slice(&frame.payload).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_pairs_with_the_link_once_the_person_confirms_its_code() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let port = free_port();
    let mut pairing = PairCode::start(&folders, port);
    let link: Link = pairing.line_with("pinrail://pair?").parse().unwrap();
    assert_eq!(link.address, format!("127.0.0.1:{port}").parse().unwrap());
    // the address is listened on, and kept only once a device pairs
    let kept = || {
        pinrail_host::client::Client::observe(&host.registration)
            .unwrap()
            .call("machine.addresses", json!({}))
            .unwrap()["direct"]
            .clone()
    };
    assert_eq!(kept(), Value::Null);

    let device = Keys::generate().unwrap();
    let (code, mut reader, _asking) = ask_to_pair(&link, &device, "MacBook").await;
    // the person sees the device's name and its code, and says yes
    let asks = pairing.line_with("asks to pair");
    assert!(asks.starts_with("MacBook asks"), "{asks}");
    assert!(asks.contains(&code), "{asks} does not show {code}");
    pairing.input.write_all(b"y\n").unwrap();
    let answer = answer(&mut reader).await;
    assert_eq!(answer["paired"], true, "{answer}");
    // with this machine's name, which the device shows the host by
    assert!(
        answer["name"].as_str().is_some_and(|n| !n.is_empty()),
        "{answer}"
    );
    pairing.line_with("Paired MacBook.");
    assert_eq!(pairing.exit_code(), Some(0));
    let deadline = std::time::Instant::now() + common::within(10);
    while kept() != json!({"addresses": ["127.0.0.1"], "port": port}) {
        assert!(std::time::Instant::now() < deadline, "{}", kept());
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }

    let devices = pairing::devices(&Paths::new(&folders.data)).unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(
        (devices[0].key, devices[0].name.as_str()),
        (*device.public(), "MacBook")
    );
    // the device now connects as a paired one
    let stream = TcpStream::connect(link.address).await.unwrap();
    let (reader, writer) = stream.into_split();
    assert!(
        pinrail_channel::connect(reader, writer, &device, &link.host)
            .await
            .is_ok()
    );

    // the link worked once
    let stream = TcpStream::connect(link.address).await.unwrap();
    let (reader, writer) = stream.into_split();
    let other = Keys::generate().unwrap();
    let again =
        pinrail_channel::connect_to_pair(reader, writer, &other, &link.host, &link.secret).await;
    assert!(again.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn a_device_whose_code_the_person_refuses_is_not_paired() {
    let folders = folders();
    let _host = serve(&folders, &[]);
    let mut pairing = PairCode::start(&folders, free_port());
    let link: Link = pairing.line_with("pinrail://pair?").parse().unwrap();

    let device = Keys::generate().unwrap();
    let (_, mut reader, _asking) = ask_to_pair(&link, &device, "Stranger").await;
    pairing.line_with("asks to pair");
    pairing.input.write_all(b"\n").unwrap();
    assert_eq!(answer(&mut reader).await, json!({"paired": false}));
    pairing.line_with("Did not pair Stranger.");
    assert_eq!(pairing.exit_code(), Some(1));
    assert_eq!(pairing::devices(&Paths::new(&folders.data)).unwrap(), []);

    // nor can it connect as a paired device: with no device paired, the
    // host no longer listens on the address it added for the code
    let deadline = std::time::Instant::now() + common::within(10);
    while TcpStream::connect(link.address).await.is_ok() {
        assert!(std::time::Instant::now() < deadline, "still listening");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
}

#[test]
fn a_new_code_replaces_the_one_that_waited() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let port = free_port();
    let mut client = pinrail_host::client::Client::observe(&host.registration).unwrap();
    let params = json!({"address": "127.0.0.1", "port": port});
    let first: Link = client.call("host.pair_code", params.clone()).unwrap()["link"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    let second: Link = client.call("host.pair_code", params).unwrap()["link"]
        .as_str()
        .unwrap()
        .parse()
        .unwrap();
    assert_ne!(first.secret, second.secret);
    assert_eq!(first.host, second.host);

    let runtime = tokio::runtime::Runtime::new().unwrap();
    let device = Keys::generate().unwrap();
    let pair_with = |link: Link| {
        runtime.block_on(async {
            let stream = TcpStream::connect(link.address).await.unwrap();
            let (reader, writer) = stream.into_split();
            pinrail_channel::connect_to_pair(reader, writer, &device, &link.host, &link.secret)
                .await
                .is_ok()
        })
    };
    // the host keeps listening there for the new code
    let found = client.call("machine.addresses", json!({})).unwrap();
    assert_eq!(found["listening"], json!([format!("127.0.0.1:{port}")]));
    assert!(!pair_with(first));
    assert!(pair_with(second));
}

#[tokio::test(flavor = "multi_thread")]
async fn ctrl_c_at_pair_code_ends_the_pairing_and_the_listener_it_added() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut pairing = PairCode::start(&folders, free_port());
    let link: Link = pairing.line_with("pinrail://pair?").parse().unwrap();
    // as Ctrl+C does
    let _ = pairing.child.kill();
    let _ = pairing.child.wait();

    let registration = host.registration.clone();
    let deadline = std::time::Instant::now() + common::within(10);
    loop {
        let registration = registration.clone();
        let status = tokio::task::spawn_blocking(move || {
            pinrail_host::client::Client::observe(&registration)
                .unwrap()
                .call("machine.addresses", json!({}))
                .unwrap()
        })
        .await
        .unwrap();
        if status["direct"].is_null() && status["listening"] == json!([]) {
            break;
        }
        assert!(std::time::Instant::now() < deadline, "{status}");
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    // nothing listens for the link any more
    assert!(TcpStream::connect(link.address).await.is_err());
    assert_eq!(pairing::devices(&Paths::new(&folders.data)).unwrap(), []);
}

#[test]
fn another_port_is_refused_while_devices_are_paired() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let port = free_port();
    let mut client = pinrail_host::client::Client::observe(&host.registration).unwrap();
    client
        .call(
            "host.direct",
            json!({"addresses": ["127.0.0.1"], "port": port}),
        )
        .unwrap();
    let device = Keys::generate().unwrap();
    pairing::pair(&Paths::new(&folders.data), device.public(), "laptop").unwrap();
    let other = client.call(
        "host.pair_code",
        json!({"address": "127.0.0.1", "port": free_port()}),
    );
    assert!(other.is_err(), "{other:?}");
    // the same port, or none, still makes a code
    client
        .call(
            "host.pair_code",
            json!({"address": "127.0.0.1", "port": port}),
        )
        .unwrap();
    client
        .call("host.pair_code", json!({"address": "127.0.0.1"}))
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_paired_device_cannot_make_a_pairing_code() {
    use pinrail_host::link::{Connector, HostError, HostLink, HostState};
    let folders = folders();
    let host = serve(&folders, &[]);
    let port = free_port();
    let registration = host.registration.clone();
    tokio::task::spawn_blocking(move || {
        pinrail_host::client::Client::observe(&registration)
            .unwrap()
            .call(
                "host.direct",
                json!({"addresses": ["127.0.0.1"], "port": port}),
            )
            .unwrap()
    })
    .await
    .unwrap();
    let device = Keys::generate().unwrap();
    let host_key = pairing::pair(&Paths::new(&folders.data), device.public(), "laptop").unwrap();
    let link = HostLink::start(
        Connector::Direct {
            addresses: vec![format!("127.0.0.1:{port}").parse().unwrap()],
            device,
            host: host_key,
        },
        "pinrail-core/test",
    );
    let mut states = link.watch();
    tokio::time::timeout(common::within(15), async {
        while !matches!(*states.borrow_and_update(), HostState::Ready { .. }) {
            states.changed().await.unwrap();
        }
    })
    .await
    .unwrap();
    let refused = link
        .call("host.pair_code", json!({"address": "127.0.0.1"}))
        .await;
    assert!(
        matches!(&refused, Err(HostError::Refused { code, .. }) if code == "refused"),
        "{refused:?}"
    );
    link.stop();
}

#[test]
fn pair_code_asks_before_it_listens_on_a_public_address() {
    let folders = folders();
    let host = serve(&folders, &[]);
    let mut child = command(&folders, &["pair-code", "--address", "203.0.113.7"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(b"n\n").unwrap();
    let out = child.wait_with_output().unwrap();
    let said = String::from_utf8_lossy(&out.stdout);
    assert!(!out.status.success(), "{said}");
    assert!(said.contains("203.0.113.7 is a public address"), "{said}");
    assert!(!said.contains("pinrail://pair?"), "{said}");
    let found = pinrail_host::client::Client::observe(&host.registration)
        .unwrap()
        .call("machine.addresses", json!({}))
        .unwrap();
    assert_eq!(found["listening"], json!([]));
}
