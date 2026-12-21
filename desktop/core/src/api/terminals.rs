//! A terminal of the host, streamed to a viewer over a WebSocket. The
//! person's window asks for a ticket, which opens one attach within 30
//! seconds, and the core relays the frames of the host's terminal channel
//! to the socket and back: a snapshot, then the output with its stream
//! offset, and the viewer's input, credit, size, control, focus and
//! display facts.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use pinrail_host_client::link::{Channel, HostError, HostState};
use pinrail_protocol::frame::{Frame, kind};
use serde_json::{Value, json};

use super::ApiState;
use super::guard::{Authorized, TerminalsAttach, refuse};

/// How long a ticket opens an attach.
const TICKET_FOR: Duration = Duration::from_secs(30);
/// The largest message a window may send.
const MAX_FROM_WINDOW: usize = 64 * 1024;
/// How long one message to the window may take to go out before the
/// window counts as too slow.
const SEND_WITHIN: Duration = Duration::from_secs(10);
/// The window protocol's version.
const VERSION: u64 = 1;

/// The close codes of the attach socket.
mod close {
    pub const DONE: u16 = 1000;
    pub const BAD_TICKET: u16 = 4001;
    pub const FORBIDDEN_ORIGIN: u16 = 4003;
    pub const UNKNOWN_TERMINAL: u16 = 4004;
    pub const TOO_SLOW: u16 = 4008;
    pub const HOST_OFFLINE: u16 = 4010;
    pub const REPLACED: u16 = 4011;
}

/// The control request that is granted only while nobody controls the
/// terminal.
const TAKE_IF_FREE: &str = "take_if_free";

/// The binary message kinds.
const OUTPUT: u8 = 0x01;
const SNAPSHOT: u8 = 0x02;
const INPUT: u8 = 0x10;
const REPLY: u8 = 0x11;

/// A ticket not yet used: the terminal it opens, the browser extension's
/// origin it was issued to (none for the app's window), and when it expires.
struct Issued {
    terminal: String,
    origin: Option<String>,
    until: Instant,
}

/// The tickets not yet used.
#[derive(Clone, Default)]
pub struct Tickets(Arc<Mutex<HashMap<String, Issued>>>);

impl Tickets {
    fn issue(&self, terminal: &str, origin: Option<String>) -> String {
        let mut bytes = [0u8; 32];
        getrandom::fill(&mut bytes).expect("the operating system's random numbers");
        let ticket: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let mut tickets = self.0.lock().unwrap_or_else(|e| e.into_inner());
        tickets.retain(|_, issued| issued.until > Instant::now());
        tickets.insert(
            ticket.clone(),
            Issued {
                terminal: terminal.to_string(),
                origin,
                until: Instant::now() + TICKET_FOR,
            },
        );
        ticket
    }

    /// Uses up a ticket issued for `terminal` that has not expired, and
    /// answers the extension origin it was issued to, if any.
    fn take(&self, ticket: &str, terminal: &str) -> Option<Option<String>> {
        let mut tickets = self.0.lock().unwrap_or_else(|e| e.into_inner());
        tickets
            .remove(ticket)
            .filter(|issued| issued.terminal == terminal && issued.until > Instant::now())
            .map(|issued| issued.origin)
    }
}

pub fn routes() -> Router<ApiState> {
    Router::new()
        .route("/api/v1/terminals/{terminal}/tickets", post(ticket))
        .route("/api/v1/terminals/{terminal}/attach", get(attach))
}

/// A ticket that opens one attach to the terminal within 30 seconds, for
/// the app's window or a browser extension granted the terminals. An
/// extension's ticket opens the terminal from its own origin only. The
/// terminal is `<host>:<terminal id>`. Answers 201.
async fn ticket(
    State(state): State<ApiState>,
    allowed: Authorized<TerminalsAttach>,
    Path(terminal): Path<String>,
) -> Response {
    if host_terminal(&terminal).is_none() {
        return refuse(
            StatusCode::NOT_FOUND,
            "not_found",
            format!("terminal {terminal} not found"),
        );
    }
    // the person's own shells are not a browser's to open
    if allowed.extension.is_some() {
        match state.app.runtime().is_shell(&terminal).await {
            Ok(false) => {}
            Ok(true) => {
                return refuse(
                    StatusCode::FORBIDDEN,
                    "forbidden",
                    "a browser extension cannot open the person's own terminals".to_string(),
                );
            }
            Err(error) => return super::runs::run_error(error),
        }
    }
    let ticket = state
        .tickets
        .issue(&terminal, allowed.extension.map(|e| e.origin));
    (
        StatusCode::CREATED,
        Json(json!({"ticket": ticket, "expires_in": TICKET_FOR.as_secs()})),
    )
        .into_response()
}

/// The host and the host's own terminal id of `<host>:<terminal id>`.
fn host_terminal(terminal: &str) -> Option<(&str, &str)> {
    terminal
        .split_once(':')
        .filter(|(host, id)| !host.is_empty() && !id.is_empty())
}

/// Upgrades to the attach socket. A socket that may not attach is opened
/// and closed at once with the code that says why.
async fn attach(
    State(state): State<ApiState>,
    Path(terminal): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    let origin = headers
        .get(header::ORIGIN)
        .map(|o| o.to_str().unwrap_or(""));
    let from_shell = origin.is_none_or(|o| super::shell_origins().iter().any(|s| s == o));
    let ticket = query.get("ticket").map(String::as_str).unwrap_or("");
    let forbidden = Some((close::FORBIDDEN_ORIGIN, "forbidden origin"));
    let refused = match state.tickets.take(ticket, &terminal) {
        // an extension's ticket, from that extension
        Some(Some(issued)) if origin == Some(issued.as_str()) => None,
        Some(Some(_)) => forbidden,
        // the window's ticket, from the window or a program
        Some(None) if from_shell => None,
        Some(None) => forbidden,
        // a page of another origin is refused for its origin first
        None if !from_shell && !origin.is_some_and(crate::browser::is_extension_origin) => {
            forbidden
        }
        None => Some((close::BAD_TICKET, "bad ticket")),
    };
    let app = state.app.clone();
    upgrade
        .max_message_size(MAX_FROM_WINDOW)
        .on_upgrade(move |mut socket| async move {
            if let Some((code, reason)) = refused {
                close_with(&mut socket, code, reason).await;
                return;
            }
            relay(socket, &app, &terminal, &query).await;
        })
}

async fn close_with(socket: &mut WebSocket, code: u16, reason: &str) {
    let _ = socket
        .send(Message::Close(Some(CloseFrame {
            code,
            reason: reason.into(),
        })))
        .await;
}

/// Attaches to the terminal through the host link, then relays until
/// either side ends.
async fn relay(
    mut socket: WebSocket,
    app: &crate::Pinrail,
    terminal: &str,
    query: &HashMap<String, String>,
) {
    let Some((host, id)) = host_terminal(terminal) else {
        return close_with(&mut socket, close::UNKNOWN_TERMINAL, "unknown terminal").await;
    };
    let Some(link) = app
        .runtime()
        .link(host)
        .filter(|l| matches!(l.state(), HostState::Ready { .. }))
    else {
        return close_with(&mut socket, close::HOST_OFFLINE, "host offline").await;
    };
    let HostState::Ready { instance } = link.state() else {
        return close_with(&mut socket, close::HOST_OFFLINE, "host offline").await;
    };
    let number = |key: &str| query.get(key).and_then(|v| v.parse::<u64>().ok());
    let mut params = json!({
        "terminal": id,
        "mode": "observe",
        "cols": number("cols").unwrap_or(80),
        "rows": number("rows").unwrap_or(24),
        "history": number("history").unwrap_or(5_000),
        "formats": query
            .get("formats")
            .map(|f| f.split(',').filter(|f| !f.is_empty()).collect::<Vec<_>>())
            .unwrap_or_else(|| vec!["vt"]),
    });
    if let Some(offset) = number("resume_from") {
        params["resume_from"] = json!(offset);
    }
    // the terminal's size, for the hello
    let listed = match link.call("terminal.list", json!({})).await {
        Ok(list) => list
            .as_array()
            .and_then(|l| l.iter().find(|t| t["terminal"] == id))
            .cloned(),
        Err(_) => return close_with(&mut socket, close::HOST_OFFLINE, "host offline").await,
    };
    let Some(listed) = listed.filter(|t| t.get("exit").is_none()) else {
        return close_with(&mut socket, close::UNKNOWN_TERMINAL, "unknown terminal").await;
    };
    let channel = match link.attach(params.clone()).await {
        Ok(channel) => channel,
        Err(HostError::Refused { .. }) => {
            return close_with(&mut socket, close::UNKNOWN_TERMINAL, "unknown terminal").await;
        }
        Err(_) => return close_with(&mut socket, close::HOST_OFFLINE, "host offline").await,
    };
    let hello = json!({
        "t": "hello",
        "v": VERSION,
        "terminal": terminal,
        "cols": listed["cols"],
        "rows": listed["rows"],
        "role": "observer",
        "features": [],
    });
    let mut channel = channel;
    if send(&mut socket, Message::Text(hello.to_string().into()))
        .await
        .is_err()
    {
        return;
    }
    let attached = Attached {
        link: &link,
        params,
        instance,
    };
    let code = relay_frames(&mut socket, &mut channel, &attached).await;
    drop(channel);
    if let Some((code, reason)) = code {
        close_with(&mut socket, code, reason).await;
    }
}

/// Where the viewer's stream stands: inside a snapshot or not, and the
/// offset of the next output byte.
#[derive(Default)]
struct Stream {
    in_snapshot: bool,
    offset: u64,
}

/// Why sending to the window failed.
enum SendError {
    Gone,
    TooSlow,
}

async fn send(socket: &mut WebSocket, message: Message) -> Result<(), SendError> {
    match tokio::time::timeout(SEND_WITHIN, socket.send(message)).await {
        Ok(Ok(())) => Ok(()),
        Ok(Err(_)) => Err(SendError::Gone),
        Err(_) => Err(SendError::TooSlow),
    }
}

/// How long a window's terminal waits for its link to come back, as after
/// a move to a better route, before the window is told the host is
/// offline.
const REATTACH_WITHIN: Duration = Duration::from_secs(5);

/// What a relay attached to, to attach again after the link reconnects.
struct Attached<'a> {
    link: &'a pinrail_host_client::link::HostLink,
    /// The attach's params, without `resume_from`.
    params: Value,
    /// The host instance whose output offsets the window has.
    instance: String,
}

/// What the window last told the terminal, which a channel attached again
/// is told too: its size, its display facts, whether it controls the
/// terminal, as the host last said, and its focus.
#[derive(Default)]
struct Viewer {
    size: Option<(u16, u16)>,
    facts: Option<Vec<u8>>,
    control: Option<Vec<u8>>,
    focus: Option<Vec<u8>>,
}

impl Viewer {
    /// Notes a frame the window sent, and gives whether a channel attached
    /// again is told it anyway.
    fn note(&mut self, kind: u8, payload: &[u8]) -> bool {
        match kind {
            kind::RESIZE => {
                if let [a, b, c, d] = *payload {
                    self.size = Some((u16::from_le_bytes([a, b]), u16::from_le_bytes([c, d])));
                }
            }
            kind::FACTS => self.facts = Some(payload.to_vec()),
            // the window may not be given it: the role it hears says so
            kind::CONTROL if *payload == *json!(TAKE_IF_FREE).to_string().as_bytes() => {
                return false;
            }
            kind::CONTROL => self.control = Some(payload.to_vec()),
            kind::FOCUS => self.focus = Some(payload.to_vec()),
            _ => return false,
        }
        true
    }

    /// Notes the role the host gave the window: it takes control by typing
    /// too, and loses it to another window, which no frame of its own says.
    fn heard(&mut self, frame: &Frame) {
        if frame.kind != kind::META {
            return;
        }
        let Ok(meta) = serde_json::from_slice::<Value>(&frame.payload) else {
            return;
        };
        if meta["type"] == "role" {
            self.control = match meta["role"].as_str() {
                Some("controller") => Some(json!("take").to_string().into_bytes()),
                _ => None,
            };
        }
    }

    /// Tells a channel attached again what the window told the last: the
    /// size is in its attach, and the facts go before control, which takes
    /// them.
    fn tell(&self, channel: &Channel) -> Result<(), ()> {
        let frames = [
            (kind::FACTS, &self.facts),
            (kind::CONTROL, &self.control),
            (kind::FOCUS, &self.focus),
        ];
        for (kind, payload) in frames {
            if let Some(payload) = payload {
                channel.send(kind, payload.clone()).map_err(|_| ())?;
            }
        }
        Ok(())
    }
}

impl Attached<'_> {
    /// The terminal's channel again, from the output byte at `offset`,
    /// once the link is back to the same host instance within
    /// [`REATTACH_WITHIN`], and told what `viewer` told the last.
    async fn again(&self, offset: u64, viewer: &Viewer) -> Option<Channel> {
        let mut params = self.params.clone();
        params["resume_from"] = json!(offset);
        if let Some((cols, rows)) = viewer.size {
            params["cols"] = json!(cols);
            params["rows"] = json!(rows);
        }
        let mut state = self.link.watch();
        tokio::time::timeout(REATTACH_WITHIN, async {
            loop {
                let ready = match &*state.borrow_and_update() {
                    HostState::Ready { instance } if *instance == self.instance => true,
                    // another host has other offsets
                    HostState::Ready { .. } => return None,
                    _ => false,
                };
                // a link that still says ready may be dropping: try again
                // when its state changes
                if ready
                    && let Ok(channel) = self.link.attach(params.clone()).await
                    && viewer.tell(&channel).is_ok()
                {
                    return Some(channel);
                }
                state.changed().await.ok()?;
            }
        })
        .await
        .ok()
        .flatten()
    }
}

/// Relays until either side ends. Returns the code to close the socket
/// with, or `None` when the window went away. When the link drops, as when
/// it moves to a better route, the terminal is attached again from the
/// last byte the window has, so that the window misses nothing.
async fn relay_frames(
    socket: &mut WebSocket,
    channel: &mut Channel,
    attached: &Attached<'_>,
) -> Option<(u16, &'static str)> {
    let mut stream = Stream::default();
    let mut viewer = Viewer::default();
    loop {
        tokio::select! {
            frame = channel.frames.recv() => {
                let Some(frame) = frame else {
                    // a snapshot cut short cannot be resumed
                    if !stream.in_snapshot
                        && let Some(again) = attached.again(stream.offset, &viewer).await
                    {
                        *channel = again;
                        continue;
                    }
                    return Some((close::HOST_OFFLINE, "host offline"));
                };
                if frame.kind == kind::CLOSE {
                    let reason: Value = serde_json::from_slice(&frame.payload).unwrap_or_default();
                    return Some(match reason["reason"].as_str() {
                        Some("exited") => (close::DONE, "exited"),
                        Some("replaced") => (close::REPLACED, "replaced"),
                        _ => (close::HOST_OFFLINE, "host offline"),
                    });
                }
                viewer.heard(&frame);
                let Some(message) = to_window(&frame, &mut stream) else {
                    continue;
                };
                match send(socket, message).await {
                    Ok(()) => {}
                    Err(SendError::Gone) => return None,
                    Err(SendError::TooSlow) => return Some((close::TOO_SLOW, "too slow")),
                }
            }
            message = socket.recv() => {
                let message = match message {
                    Some(Ok(message)) => message,
                    _ => return None,
                };
                if matches!(message, Message::Close(_)) {
                    return None;
                }
                for (kind, payload) in from_window(&message) {
                    let told = viewer.note(kind, &payload);
                    if channel.send(kind, payload.clone()).is_ok() {
                        continue;
                    }
                    // the link dropped: what the window sent goes on the
                    // channel attached again, unless that is told it anyway
                    let again = match stream.in_snapshot {
                        false => attached.again(stream.offset, &viewer).await,
                        true => None,
                    };
                    let Some(again) = again else {
                        return Some((close::HOST_OFFLINE, "host offline"));
                    };
                    *channel = again;
                    if !told && channel.send(kind, payload).is_err() {
                        return Some((close::HOST_OFFLINE, "host offline"));
                    }
                }
            }
        }
    }
}

/// A frame of the host's terminal channel as the window reads it, or
/// `None` for one the window does not need.
fn to_window(frame: &Frame, stream: &mut Stream) -> Option<Message> {
    match frame.kind {
        kind::DATA if stream.in_snapshot => {
            let mut bytes = Vec::with_capacity(1 + frame.payload.len());
            bytes.push(SNAPSHOT);
            bytes.extend(&frame.payload);
            Some(Message::Binary(bytes.into()))
        }
        kind::DATA => {
            let mut bytes = Vec::with_capacity(9 + frame.payload.len());
            bytes.push(OUTPUT);
            bytes.extend(stream.offset.to_le_bytes());
            bytes.extend(&frame.payload);
            stream.offset += frame.payload.len() as u64;
            Some(Message::Binary(bytes.into()))
        }
        kind::META => {
            let mut value: Value = serde_json::from_slice(&frame.payload).ok()?;
            let object = value.as_object_mut()?;
            let kind = object.remove("type")?;
            match kind.as_str()? {
                "snapshot_begin" => {
                    stream.in_snapshot = true;
                    // the offset of the cut: output after the snapshot
                    // starts there
                    let cut = object.remove("offset").unwrap_or(json!(0));
                    stream.offset = cut.as_u64().unwrap_or(0);
                    object.insert("cut".into(), cut);
                }
                "snapshot_end" => stream.in_snapshot = false,
                "resume" => stream.offset = object.get("offset")?.as_u64()?,
                _ => {}
            }
            object.insert("t".into(), kind);
            Some(Message::Text(value.to_string().into()))
        }
        _ => None,
    }
}

/// The frames a window's message becomes on the host's terminal channel.
/// A message the window protocol does not have becomes none.
fn from_window(message: &Message) -> Vec<(u8, Vec<u8>)> {
    match message {
        Message::Binary(bytes) => match bytes.split_first() {
            Some((&INPUT, input)) => vec![(kind::DATA, input.to_vec())],
            Some((&REPLY, reply)) => vec![(kind::REPLY, reply.to_vec())],
            _ => vec![],
        },
        Message::Text(text) => {
            let Ok(value) = serde_json::from_str::<Value>(text) else {
                return vec![];
            };
            let size = |key: &str| {
                value[key]
                    .as_u64()
                    .and_then(|n| u16::try_from(n).ok())
                    .filter(|n| *n > 0)
            };
            match value["t"].as_str() {
                Some("credit") => value["bytes"]
                    .as_u64()
                    .and_then(|n| u32::try_from(n).ok())
                    .map(|n| vec![(kind::CREDIT, n.to_le_bytes().to_vec())])
                    .unwrap_or_default(),
                Some("resize") => match (size("cols"), size("rows")) {
                    (Some(cols), Some(rows)) => {
                        let mut payload = cols.to_le_bytes().to_vec();
                        payload.extend(rows.to_le_bytes());
                        vec![(kind::RESIZE, payload)]
                    }
                    _ => vec![],
                },
                Some("control") => {
                    let take = match (value["take"] == true, value["if_free"] == true) {
                        (true, true) => TAKE_IF_FREE,
                        (true, false) => "take",
                        (false, _) => "release",
                    };
                    vec![(kind::CONTROL, json!(take).to_string().into_bytes())]
                }
                Some("facts") => {
                    let facts = json!({
                        "foreground": value["fg"],
                        "background": value["bg"],
                        "cursor": value["cursor"],
                        "color_scheme": value["color_scheme"],
                    });
                    vec![(kind::FACTS, facts.to_string().into_bytes())]
                }
                Some("focus") => vec![(kind::FOCUS, vec![u8::from(value["in"] == true)])],
                _ => vec![],
            }
        }
        _ => vec![],
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(value: Value) -> Frame {
        Frame {
            channel: 1,
            kind: kind::META,
            payload: value.to_string().into_bytes(),
        }
    }

    fn data(bytes: &[u8]) -> Frame {
        Frame {
            channel: 1,
            kind: kind::DATA,
            payload: bytes.to_vec(),
        }
    }

    fn binary(message: Option<Message>) -> Vec<u8> {
        match message {
            Some(Message::Binary(bytes)) => bytes.to_vec(),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn output_after_a_snapshot_carries_its_offset_from_the_cut() {
        let mut stream = Stream::default();
        let begin = to_window(
            &meta(
                json!({"type": "snapshot_begin", "format": "vt", "cols": 80, "rows": 24, "offset": 100}),
            ),
            &mut stream,
        );
        let Some(Message::Text(begin)) = begin else {
            panic!()
        };
        let begin: Value = serde_json::from_str(&begin).unwrap();
        assert_eq!(begin["t"], "snapshot_begin");
        assert_eq!(begin["cut"], 100);
        assert!(begin.get("offset").is_none());
        assert_eq!(
            binary(to_window(&data(b"screen"), &mut stream)),
            b"\x02screen"
        );
        to_window(&meta(json!({"type": "snapshot_end"})), &mut stream);
        let mut first = vec![OUTPUT];
        first.extend(100u64.to_le_bytes());
        first.extend(b"ab");
        assert_eq!(binary(to_window(&data(b"ab"), &mut stream)), first);
        let mut second = vec![OUTPUT];
        second.extend(102u64.to_le_bytes());
        second.extend(b"c");
        assert_eq!(binary(to_window(&data(b"c"), &mut stream)), second);
    }

    #[test]
    fn a_resumed_stream_continues_from_the_offset_the_viewer_read_to() {
        let mut stream = Stream::default();
        to_window(&meta(json!({"type": "resume", "offset": 7})), &mut stream);
        assert_eq!(
            &binary(to_window(&data(b"x"), &mut stream))[1..9],
            7u64.to_le_bytes()
        );
    }

    #[test]
    fn the_windows_messages_become_the_hosts_frames() {
        let text = |value: Value| Message::Text(value.to_string().into());
        assert_eq!(
            from_window(&Message::Binary(b"\x10ls".to_vec().into())),
            [(kind::DATA, b"ls".to_vec())]
        );
        assert_eq!(
            from_window(&Message::Binary(b"\x11\x1b[1;1R".to_vec().into())),
            [(kind::REPLY, b"\x1b[1;1R".to_vec())]
        );
        assert_eq!(
            from_window(&text(json!({"t": "credit", "bytes": 4096}))),
            [(kind::CREDIT, 4096u32.to_le_bytes().to_vec())]
        );
        assert_eq!(
            from_window(&text(json!({"t": "resize", "cols": 132, "rows": 40}))),
            [(kind::RESIZE, vec![132, 0, 40, 0])]
        );
        assert_eq!(
            from_window(&text(json!({"t": "control", "take": true}))),
            [(kind::CONTROL, b"\"take\"".to_vec())]
        );
        assert_eq!(
            from_window(&text(
                json!({"t": "control", "take": true, "if_free": true})
            )),
            [(kind::CONTROL, b"\"take_if_free\"".to_vec())]
        );
        assert_eq!(
            from_window(&text(json!({"t": "focus", "in": true}))),
            [(kind::FOCUS, vec![1])]
        );
        let facts = from_window(&text(
            json!({"t": "facts", "fg": "#ffffff", "bg": "#000000"}),
        ));
        let sent: Value = serde_json::from_slice(&facts[0].1).unwrap();
        assert_eq!(sent["foreground"], "#ffffff");
        assert_eq!(sent["background"], "#000000");
        // what the protocol does not have is dropped
        assert!(from_window(&Message::Binary(b"\x7fx".to_vec().into())).is_empty());
        assert!(from_window(&text(json!({"t": "resize", "cols": 0, "rows": 5}))).is_empty());
    }
}
