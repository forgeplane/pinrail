//! The requests that the `pinrail` command on a server sends through its
//! host's forwarder: each is answered by this core's own API, as the run
//! whose token it carries. A request without the token of a run on that
//! server is refused, so a forwarded request is never the person's.
//!
//! The reports and statuses the forwarder answered itself come in order,
//! each with a key, and are taken one at a time; a key already taken, as
//! after a reconnect, is only acknowledged again.

use std::collections::{HashSet, VecDeque};
use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, header};
use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use pinrail_host::link::HostLink;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tower::ServiceExt;

use crate::Pinrail;

/// The most an answer's body may be: it crosses the link in one frame.
const MAX_ANSWER: usize = pinrail_host::forward::MAX_BODY;
/// How many keys of taken requests are remembered.
const KEPT_KEYS: usize = 4_096;

/// Answers the requests a server's host forwards.
#[derive(Clone)]
pub(super) struct Forwarded {
    app: Arc<Pinrail>,
    host: String,
    router: axum::Router,
    queued: mpsc::UnboundedSender<(HostLink, Value)>,
}

impl Forwarded {
    /// For the server `host`, taking its queued requests one at a time.
    pub(super) fn new(app: Arc<Pinrail>, host: &str) -> Forwarded {
        let (queued, mut taking) = mpsc::unbounded_channel::<(HostLink, Value)>();
        let forwarded = Forwarded {
            router: crate::api::router(app.clone()),
            app,
            host: host.to_string(),
            queued,
        };
        let worker = forwarded.clone();
        tokio::spawn(async move {
            let mut taken: (HashSet<String>, VecDeque<String>) = Default::default();
            while let Some((link, entry)) = taking.recv().await {
                let Some(key) = entry["key"].as_str().map(str::to_string) else {
                    continue;
                };
                if !taken.0.contains(&key) {
                    worker.answer(&entry["request"]).await;
                    taken.0.insert(key.clone());
                    taken.1.push_back(key.clone());
                    if taken.1.len() > KEPT_KEYS
                        && let Some(oldest) = taken.1.pop_front()
                    {
                        taken.0.remove(&oldest);
                    }
                }
                let _ = link.call("api.done", json!({"key": key})).await;
            }
        });
        forwarded
    }

    /// Starts the host's forwarder, and takes the requests that waited in
    /// its outbox. Answers the forwarder's address.
    pub(super) async fn connected(&self, link: &HostLink) -> Option<String> {
        let url = link
            .call("api.start", json!({}))
            .await
            .ok()?
            .get("url")?
            .as_str()?
            .to_string();
        self.take_pending(link).await;
        Some(url)
    }

    /// Takes the requests waiting in the host's outbox, in order.
    pub(super) async fn take_pending(&self, link: &HostLink) {
        if let Ok(pending) = link.call("api.pending", json!({})).await {
            for entry in pending["requests"].as_array().into_iter().flatten() {
                let _ = self.queued.send((link.clone(), entry.clone()));
            }
        }
    }

    /// An `api` notification of the host: a queued request, taken in
    /// order, or one that waits for its answer.
    pub(super) fn notified(&self, link: &HostLink, params: Value) {
        if params.get("key").is_some() {
            let _ = self.queued.send((link.clone(), params));
            return;
        }
        let Some(id) = params["id"].as_u64() else {
            return;
        };
        let (forwarded, link) = (self.clone(), link.clone());
        tokio::spawn(async move {
            let mut reply = forwarded.answer(&params["request"]).await;
            reply["id"] = json!(id);
            let _ = link.call("api.reply", reply).await;
        });
    }

    /// This core's answer to a forwarded request, as `{status, headers,
    /// body}` with the body in base64.
    async fn answer(&self, request: &Value) -> Value {
        match self.request(request) {
            Ok(request) => match self.router.clone().oneshot(request).await {
                Ok(response) => {
                    let status = response.status().as_u16();
                    let headers: Vec<Value> = response
                        .headers()
                        .iter()
                        .map(|(k, v)| json!([k.as_str(), String::from_utf8_lossy(v.as_bytes())]))
                        .collect();
                    match axum::body::to_bytes(response.into_body(), MAX_ANSWER).await {
                        Ok(body) => {
                            json!({"status": status, "headers": headers, "body": BASE64.encode(body)})
                        }
                        Err(_) => refused(
                            502,
                            "too_large",
                            "the answer is too large to send to a server",
                        ),
                    }
                }
                Err(never) => match never {},
            },
            Err(refusal) => refusal,
        }
    }

    /// The request to give this core's API, as the run whose token it
    /// carries, or why it is refused.
    fn request(&self, forwarded: &Value) -> Result<Request<Body>, Value> {
        let headers: Vec<(String, String)> = forwarded["headers"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|h| Some((h[0].as_str()?.to_string(), h[1].as_str()?.to_string())))
            .collect();
        let token = headers
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("authorization"))
            .and_then(|(_, value)| value.strip_prefix("Run "))
            .map(str::trim)
            .filter(|token| !token.is_empty());
        let unauthorized = || {
            refused(
                401,
                "unauthorized",
                "a request from a server needs the run token of an agent Pinrail started there",
            )
        };
        let token = token.ok_or_else(unauthorized)?;
        let run = self
            .app
            .runtime()
            .db
            .run_for_token(&super::digest(token), chrono::Utc::now())
            .map_err(|_| refused(500, "internal", "the run could not be read"))?;
        if run.is_none_or(|run| run.host != self.host) {
            return Err(unauthorized());
        }
        let body = forwarded["body"]
            .as_str()
            .and_then(|b| BASE64.decode(b).ok())
            .unwrap_or_default();
        let mut request = Request::builder()
            .method(forwarded["method"].as_str().unwrap_or("GET"))
            .uri(forwarded["path"].as_str().unwrap_or("/"))
            .header(header::HOST, "127.0.0.1");
        for (name, value) in &headers {
            // what says where the request comes from is this core's to set
            let own = [
                "host",
                "origin",
                "cookie",
                "content-length",
                "connection",
                "forwarded",
            ];
            if own.iter().any(|h| name.eq_ignore_ascii_case(h))
                || name.to_ascii_lowercase().starts_with("x-forwarded-")
            {
                continue;
            }
            request = request.header(name.as_str(), value.as_str());
        }
        request
            .body(Body::from(body))
            .map_err(|_| refused(400, "invalid", "the request could not be read"))
    }
}

/// An answer this core gives itself, worded as the API words a refusal:
/// `{"error": code, "message": message}`.
fn refused(status: u16, code: &str, message: &str) -> Value {
    let body = json!({"error": code, "message": message, "violations": []}).to_string();
    json!({
        "status": status,
        "headers": [["content-type", "application/json"]],
        "body": BASE64.encode(body),
    })
}
