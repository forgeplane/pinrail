//! The forwarder: an HTTP address on the loopback of a server, where the
//! `pinrail` command of the agents there reaches the core on the person's
//! computer through the link.
//!
//! A request becomes an `api` notification to the core, which answers it
//! with `api.reply`. A hook's report is answered at once with 202, and so
//! is a status while the link is down or older ones still wait: they wait
//! in an outbox on disk, in order, until the core takes each with
//! `api.done`. Any other request answers 503 while no core is connected.

use std::collections::{HashMap, VecDeque};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::oneshot;

use crate::events::Events;
pub use pinrail_protocol::forward::MAX_BODY;

/// The most a request's head may be.
const MAX_HEAD: usize = 64 * 1024;
/// The most requests the outbox keeps, and the most bytes: past either,
/// the oldest are dropped.
const OUTBOX_REQUESTS: usize = 1_000;
const OUTBOX_BYTES: usize = 1024 * 1024;
/// How long a request may stay in the outbox, as one of a computer that
/// does not come back: a report that old says nothing a core needs.
const OUTBOX_FOR_SECS: u64 = 24 * 60 * 60;
/// How long a request may wait for the core's answer: longer than the
/// CLI's longest poll.
const ANSWER_WITHIN: Duration = Duration::from_secs(10 * 60);
/// How long a client may take to send its request, or to read the answer.
const REQUEST_WITHIN: Duration = Duration::from_secs(30);
/// How long the forwarder waits after a failed `accept`, as when no file
/// descriptor is left, before it accepts again.
const ACCEPT_ERROR_WAIT: Duration = Duration::from_millis(100);

pub struct Forwarder {
    url: String,
    events: Arc<Events>,
    outbox: Mutex<Outbox>,
    /// The requests waiting for the core's answer, by id.
    waiting: Mutex<HashMap<u64, oneshot::Sender<Value>>>,
    next: AtomicU64,
    /// What each key of this host instance starts with, so that a key is
    /// never used twice.
    instance: String,
}

/// The requests answered at once that the core has not taken yet, and
/// the file that keeps them.
struct Outbox {
    file: PathBuf,
    entries: VecDeque<Value>,
    bytes: usize,
    /// The keys of the entries the connected core set aside, as those of
    /// another computer's runs, until another computer's link connects.
    deferred: std::collections::HashSet<String>,
    /// The link that set them aside.
    deferred_by: Option<String>,
}

/// The time now, in seconds since the epoch.
fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs())
}

impl Outbox {
    fn load(file: PathBuf) -> Outbox {
        let entries: VecDeque<Value> = std::fs::read_to_string(&file)
            .unwrap_or_default()
            .lines()
            .filter_map(|line| serde_json::from_str(line).ok())
            .collect();
        let bytes = entries.iter().map(|e| e.to_string().len() + 1).sum();
        let mut outbox = Outbox {
            file,
            entries,
            bytes,
            deferred: Default::default(),
            deferred_by: None,
        };
        outbox.trim();
        outbox
    }

    /// Keeps `entry`, or refuses one that could not fit in the outbox
    /// alone.
    fn push(&mut self, entry: Value) -> Result<(), ()> {
        let line = entry.to_string();
        if line.len() + 1 > OUTBOX_BYTES {
            return Err(());
        }
        self.bytes += line.len() + 1;
        self.entries.push_back(entry);
        if self.trim() {
            return Ok(());
        }
        // it holds run tokens: readable by this user alone
        let mut open = std::fs::OpenOptions::new();
        open.create(true).append(true);
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
        let appended = open
            .open(&self.file)
            .and_then(|mut f| writeln!(f, "{line}"));
        if appended.is_err() {
            self.save();
        }
        Ok(())
    }

    /// Drops the oldest past the bounds, and writes the file again if any
    /// went.
    fn trim(&mut self) -> bool {
        // an entry without its time, as an older host's, is kept
        let oldest_kept = now_secs().saturating_sub(OUTBOX_FOR_SECS);
        let before = self.entries.len();
        self.entries
            .retain(|e| e["at"].as_u64().is_none_or(|at| at >= oldest_kept));
        let mut dropped = self.entries.len() != before;
        if dropped {
            self.bytes = self.entries.iter().map(|e| e.to_string().len() + 1).sum();
        }
        while self.entries.len() > OUTBOX_REQUESTS || self.bytes > OUTBOX_BYTES {
            let Some(oldest) = self.entries.pop_front() else {
                break;
            };
            self.bytes -= oldest.to_string().len() + 1;
            dropped = true;
        }
        if dropped {
            self.save();
        }
        dropped
    }

    /// Whether an entry waits that the connected core has not set aside,
    /// which a status then waits behind, in order.
    fn waiting(&self) -> bool {
        self.entries.iter().any(|e| {
            e["key"]
                .as_str()
                .is_none_or(|key| !self.deferred.contains(key))
        })
    }

    fn done(&mut self, key: &str) {
        self.deferred.remove(key);
        let before = self.entries.len();
        self.entries.retain(|e| e["key"] != key);
        if self.entries.len() != before {
            self.bytes = self.entries.iter().map(|e| e.to_string().len() + 1).sum();
            self.save();
        }
    }

    fn save(&self) {
        let mut text = String::new();
        for entry in &self.entries {
            text.push_str(&entry.to_string());
            text.push('\n');
        }
        let _ = crate::write_private(&self.file, text.as_bytes());
    }
}

impl Forwarder {
    /// Listens on `127.0.0.1`, on the port it had before when that port
    /// is free, and writes `server.json` in `data_dir` for the `pinrail`
    /// command there, unless a running core of this computer advertises
    /// itself in it.
    pub fn start(
        data_dir: &Path,
        host_dir: &Path,
        events: Arc<Events>,
        instance: &str,
    ) -> std::io::Result<Arc<Forwarder>> {
        // the agents outlive the host, with the address in PINRAIL_URL
        let port_file = host_dir.join("forwarder-port");
        let listener = std::fs::read_to_string(&port_file)
            .ok()
            .and_then(|text| text.trim().parse::<u16>().ok())
            .filter(|&port| port != 0)
            .and_then(|port| std::net::TcpListener::bind(("127.0.0.1", port)).ok());
        let listener = match listener {
            Some(listener) => listener,
            None => std::net::TcpListener::bind("127.0.0.1:0")?,
        };
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let _ = std::fs::write(&port_file, format!("{port}\n"));
        let listener = tokio::net::TcpListener::from_std(listener)?;
        let forwarder = Arc::new(Forwarder {
            url: format!("http://127.0.0.1:{port}"),
            events,
            outbox: Mutex::new(Outbox::load(host_dir.join("outbox.jsonl"))),
            waiting: Mutex::default(),
            next: AtomicU64::new(1),
            instance: instance.to_string(),
        });
        advertise(data_dir, &forwarder.url, port);
        let serving = forwarder.clone();
        tokio::spawn(async move {
            // a connection that sends nothing is dropped after a while, and
            // a failed accept does not end the forwarder
            loop {
                match listener.accept().await {
                    Ok((stream, _)) => {
                        tokio::spawn(serving.clone().serve(stream));
                    }
                    Err(_) => tokio::time::sleep(ACCEPT_ERROR_WAIT).await,
                }
            }
        });
        Ok(forwarder)
    }

    /// The address the `pinrail` command of the server's runs reaches.
    pub fn url(&self) -> &str {
        &self.url
    }

    /// The requests answered at once that the core has not taken, oldest
    /// first, without those the connected core set aside.
    pub fn pending(&self) -> Vec<Value> {
        let mut outbox = self.outbox();
        outbox.trim();
        outbox
            .entries
            .iter()
            .filter(|e| {
                e["key"]
                    .as_str()
                    .is_none_or(|key| !outbox.deferred.contains(key))
            })
            .cloned()
            .collect()
    }

    /// Forgets a request of the outbox that the core took.
    pub fn done(&self, key: &str) {
        self.outbox().done(key);
    }

    /// Keeps a request of the outbox that the core refused as another
    /// computer's, for the core that takes the host next, and lets the
    /// statuses that come after it go to this core at once.
    /// `link` is the controller's link, which set it aside.
    pub fn defer(&self, key: &str, link: Option<&str>) {
        let mut outbox = self.outbox();
        if outbox.deferred_by.as_deref() != link {
            outbox.deferred.clear();
            outbox.deferred_by = link.map(str::to_string);
        }
        if outbox.entries.iter().any(|e| e["key"] == key) {
            outbox.deferred.insert(key.to_string());
        }
    }

    /// A controller connected with the link id `link`: the requests set
    /// aside are its to take too, unless it is the link that set them
    /// aside, connected again. A connection that names no link, as an
    /// upgrade's, takes no requests.
    pub fn new_controller(&self, link: Option<&str>) {
        let Some(link) = link else {
            return;
        };
        let mut outbox = self.outbox();
        if outbox.deferred_by.as_deref() != Some(link) {
            outbox.deferred.clear();
            outbox.deferred_by = None;
        }
    }

    /// Answers a waiting request with the core's reply.
    pub fn reply(&self, id: u64, reply: Value) {
        let waiting = self
            .waiting
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
        if let Some(waiting) = waiting {
            let _ = waiting.send(reply);
        }
    }

    /// Answers 503 to every request waiting for a core that went away.
    pub fn core_gone(&self) {
        self.waiting
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }

    fn outbox(&self) -> std::sync::MutexGuard<'_, Outbox> {
        self.outbox.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn serve(self: Arc<Self>, mut stream: TcpStream) {
        let read = tokio::time::timeout(REQUEST_WITHIN, read_request(&mut stream)).await;
        let answer = match read {
            Ok(Ok(request)) => self.answer(request).await,
            Ok(Err((status, message))) => failed(status, "invalid", &message),
            Err(_) => return,
        };
        let _ = tokio::time::timeout(REQUEST_WITHIN, write_response(&mut stream, &answer)).await;
    }

    async fn answer(&self, request: Value) -> Value {
        let method = request["method"].as_str().unwrap_or("");
        let path = request["path"].as_str().unwrap_or("");
        match kind(method, path) {
            Kind::Report => self.queue(request),
            // a status answers at once when it cannot be answered in order
            // now; one with files needs the answer, to send them
            Kind::Status if !carries_files(&request) => {
                let waiting = self.outbox().waiting();
                if waiting || !self.events.subscribed() {
                    self.queue(request)
                } else {
                    self.live(request).await
                }
            }
            _ => self.live(request).await,
        }
    }

    /// Keeps the request in the outbox, tells the core if one is
    /// connected, and answers 202.
    fn queue(&self, request: Value) -> Value {
        let n = self.next.fetch_add(1, Ordering::Relaxed);
        let entry = json!({"key": format!("{}-{n}", self.instance), "request": request,
                           "at": now_secs()});
        if self.outbox().push(entry.clone()).is_err() {
            return failed(
                413,
                "too_large",
                "The request is too large to keep until Pinrail takes it",
            );
        }
        self.events.notify("api", entry);
        let body = json!({"queued": true}).to_string();
        json!({
            "status": 202,
            "headers": [["content-type", "application/json"]],
            "body": BASE64.encode(body),
        })
    }

    /// Sends the request to the core, and waits for its answer.
    async fn live(&self, request: Value) -> Value {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        let (answered, answer) = oneshot::channel();
        self.waiting
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id, answered);
        let unreachable = || {
            failed(
                503,
                "pinrail_unreachable",
                "Pinrail is not reachable from this machine",
            )
        };
        if !self
            .events
            .notify("api", json!({"id": id, "request": request}))
        {
            self.waiting
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
            return unreachable();
        }
        match tokio::time::timeout(ANSWER_WITHIN, answer).await {
            Ok(Ok(reply)) => reply,
            _ => {
                self.waiting
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .remove(&id);
                unreachable()
            }
        }
    }
}

/// The requests the forwarder answers itself.
#[derive(PartialEq)]
enum Kind {
    Report,
    Status,
    Other,
}

/// `POST /api/v1/sessions/<agent>/<session>/reports` or `/status`.
fn kind(method: &str, path: &str) -> Kind {
    let path = path.split('?').next().unwrap_or("");
    let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
    match (method, parts.as_slice()) {
        ("POST", ["api", "v1", "sessions", _, _, "reports"]) => Kind::Report,
        ("POST", ["api", "v1", "sessions", _, _, "status"]) => Kind::Status,
        _ => Kind::Other,
    }
}

/// Whether a status declares files, which it sends once answered.
fn carries_files(request: &Value) -> bool {
    request["body"]
        .as_str()
        .and_then(|b| BASE64.decode(b).ok())
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .is_some_and(|body| body.get("attachments").is_some_and(|a| !a.is_null()))
}

/// An answer the forwarder gives itself, worded as the API words a refusal:
/// `{"error": code, "message": message}`.
fn failed(status: u16, code: &str, message: &str) -> Value {
    let body = json!({"error": code, "message": message, "violations": []}).to_string();
    json!({
        "status": status,
        "headers": [["content-type", "application/json"]],
        "body": BASE64.encode(body),
    })
}

/// Reads one request: `{method, path, headers, body}`, with the body in
/// base64; or the status and message to refuse it with.
async fn read_request(stream: &mut TcpStream) -> Result<Value, (u16, String)> {
    let mut buffer = Vec::with_capacity(4096);
    let mut chunk = [0u8; 8192];
    let head_end = loop {
        if let Some(end) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            break end + 4;
        }
        if buffer.len() > MAX_HEAD {
            return Err((431, "the request's head is too large".into()));
        }
        let read = stream
            .read(&mut chunk)
            .await
            .map_err(|e| (400, e.to_string()))?;
        if read == 0 {
            return Err((400, "the request ended early".into()));
        }
        buffer.extend_from_slice(&chunk[..read]);
    };
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut parsed = httparse::Request::new(&mut headers);
    parsed
        .parse(&buffer[..head_end])
        .map_err(|e| (400, e.to_string()))?;
    let method = parsed.method.unwrap_or("GET").to_string();
    let path = parsed.path.unwrap_or("/").to_string();
    let header = |name: &str| {
        parsed
            .headers
            .iter()
            .find(|h| h.name.eq_ignore_ascii_case(name))
            .map(|h| String::from_utf8_lossy(h.value).into_owned())
    };
    if header("transfer-encoding").is_some() {
        return Err((411, "send the body with a Content-Length".into()));
    }
    if header("upgrade").is_some() {
        return Err((501, "a forwarded request cannot upgrade".into()));
    }
    let length: usize = match header("content-length") {
        Some(length) => length
            .trim()
            .parse()
            .map_err(|_| (400, "a bad Content-Length".to_string()))?,
        None => 0,
    };
    if length > MAX_BODY {
        return Err((
            413,
            format!(
                "a request from a remote host can carry at most {} MB",
                MAX_BODY / (1024 * 1024)
            ),
        ));
    }
    let headers: Vec<Value> = parsed
        .headers
        .iter()
        .map(|h| json!([h.name, String::from_utf8_lossy(h.value)]))
        .collect();
    let mut body = buffer[head_end..].to_vec();
    while body.len() < length {
        let read = stream
            .read(&mut chunk)
            .await
            .map_err(|e| (400, e.to_string()))?;
        if read == 0 {
            return Err((400, "the body ended early".into()));
        }
        body.extend_from_slice(&chunk[..read]);
    }
    body.truncate(length);
    Ok(json!({
        "method": method,
        "path": path,
        "headers": headers,
        "body": BASE64.encode(body),
    }))
}

/// Writes `{status, headers, body}` as the response, and closes.
async fn write_response(stream: &mut TcpStream, answer: &Value) -> std::io::Result<()> {
    let status = answer["status"].as_u64().unwrap_or(502) as u16;
    let body = answer["body"]
        .as_str()
        .and_then(|b| BASE64.decode(b).ok())
        .unwrap_or_default();
    let mut head = format!("HTTP/1.1 {status} {}\r\n", reason(status));
    for header in answer["headers"].as_array().into_iter().flatten() {
        let (Some(name), Some(value)) = (header[0].as_str(), header[1].as_str()) else {
            continue;
        };
        // the length and the connection are this response's own
        if ["content-length", "connection", "transfer-encoding"]
            .iter()
            .any(|h| name.eq_ignore_ascii_case(h))
        {
            continue;
        }
        if name.contains(['\r', '\n']) || value.contains(['\r', '\n']) {
            continue;
        }
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    head.push_str(&format!(
        "content-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    ));
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(&body).await?;
    stream.shutdown().await
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        411 => "Length Required",
        413 => "Payload Too Large",
        422 => "Unprocessable Entity",
        431 => "Request Header Fields Too Large",
        501 => "Not Implemented",
        503 => "Service Unavailable",
        _ => "",
    }
}

/// Writes `server.json` for the `pinrail` command of this computer, unless
/// a running core of this computer advertises itself there.
fn advertise(data_dir: &Path, url: &str, port: u16) {
    let file = data_dir.join("server.json");
    let theirs = std::fs::read_to_string(&file)
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .filter(|info| info["forwarder"] != true)
        .and_then(|info| info["pid"].as_u64())
        .and_then(|pid| u32::try_from(pid).ok())
        .is_some_and(|pid| pinrail_runtime::process::process(pid).is_some());
    if theirs {
        return;
    }
    let info = json!({
        "url": url,
        "port": port,
        "pid": std::process::id(),
        "started_at": crate::now(),
        "forwarder": true,
    });
    let _ = crate::write_private(&file, format!("{info}\n").as_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_and_statuses_are_told_from_the_rest() {
        assert!(kind("POST", "/api/v1/sessions/claude-code/abc/reports") == Kind::Report);
        assert!(kind("POST", "/api/v1/sessions/claude-code/abc/status") == Kind::Status);
        assert!(kind("POST", "/api/v1/sessions/claude-code/abc/status?x=1") == Kind::Status);
        assert!(kind("GET", "/api/v1/sessions/claude-code/abc/status") == Kind::Other);
        assert!(kind("POST", "/api/v1/reviews") == Kind::Other);
    }

    #[test]
    fn the_outbox_keeps_its_requests_in_order_across_a_restart_and_drops_the_oldest() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("outbox.jsonl");
        let mut outbox = Outbox::load(file.clone());
        for n in 0..3 {
            outbox
                .push(json!({"key": format!("i-{n}"), "request": {}}))
                .unwrap();
        }
        outbox.done("i-1");
        let again = Outbox::load(file.clone());
        let keys: Vec<&str> = again
            .entries
            .iter()
            .map(|e| e["key"].as_str().unwrap())
            .collect();
        assert_eq!(keys, ["i-0", "i-2"]);

        let mut full = Outbox::load(dir.path().join("full.jsonl"));
        for n in 0..OUTBOX_REQUESTS + 5 {
            full.push(json!({"key": format!("i-{n}"), "request": {}}))
                .unwrap();
        }
        assert_eq!(full.entries.len(), OUTBOX_REQUESTS);
        assert_eq!(full.entries[0]["key"], "i-5");
        assert_eq!(
            Outbox::load(dir.path().join("full.jsonl")).entries.len(),
            OUTBOX_REQUESTS
        );
    }

    #[test]
    fn a_request_no_core_took_for_a_day_is_dropped() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("outbox.jsonl");
        let mut outbox = Outbox::load(file.clone());
        outbox.push(json!({"key": "i-0", "request": {}})).unwrap();
        outbox.push(json!({"key": "i-1", "request": {}})).unwrap();
        // the first was queued two days ago
        let mut first = outbox.entries[0].clone();
        first["at"] = json!(now_secs() - 2 * 24 * 60 * 60);
        let second = outbox.entries[1].clone();
        let lines = format!("{first}\n{second}\n");
        std::fs::write(&file, lines).unwrap();
        let again = Outbox::load(file);
        let keys: Vec<&str> = again
            .entries
            .iter()
            .map(|e| e["key"].as_str().unwrap())
            .collect();
        assert_eq!(keys, ["i-1"]);
    }

    #[test]
    fn an_entry_too_large_for_the_outbox_is_refused_and_the_others_stay() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("outbox.jsonl");
        let mut outbox = Outbox::load(file.clone());
        outbox.push(json!({"key": "i-0", "request": {}})).unwrap();
        let large = "a".repeat(OUTBOX_BYTES);
        assert!(
            outbox
                .push(json!({"key": "i-1", "request": {"body": large}}))
                .is_err()
        );
        let again = Outbox::load(file.clone());
        let keys: Vec<&str> = again
            .entries
            .iter()
            .map(|e| e["key"].as_str().unwrap())
            .collect();
        assert_eq!(keys, ["i-0"]);
        // it holds run tokens
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    #[cfg(unix)]
    #[test]
    fn server_json_is_readable_by_this_user_alone() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        advertise(dir.path(), "http://127.0.0.1:1", 1);
        let mode = std::fs::metadata(dir.path().join("server.json"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}
