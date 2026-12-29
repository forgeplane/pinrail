//! The HTTP client. Every call returns the decoded JSON body; a 4xx/5xx
//! becomes an [`ApiError`] carrying that body, which `main` prints to stderr,
//! with exit code 2 for a refusal (4xx) and 1 for a server error (5xx).

use std::fmt;
use std::sync::OnceLock;
use std::time::Duration;

use anyhow::{Context, Result};
use serde_json::Value;
use ureq::Agent;

/// The header that tells the app a request comes from this CLI.
const CLIENT_HEADER: &str = "x-pinrail-client";
/// The headers that name the command this run of the CLI is, such as
/// `ask`, and the agent it runs under, for the app's usage data.
const COMMAND_HEADER: &str = "x-pinrail-command";
const AGENT_HEADER: &str = "x-pinrail-agent";

/// The command and the agent every request names, set once by `main`.
static CALLER: OnceLock<(String, String)> = OnceLock::new();

/// Names the command this run is, and the agent it runs under (`none`
/// outside one), in every request it makes.
pub fn set_caller(command: &str, agent: Option<&str>) {
    let _ = CALLER.set((command.to_string(), agent.unwrap_or("none").to_string()));
}

/// Adds the command and agent headers to a request, when `main` set them,
/// and the token of the run this command is part of to a request that
/// carries no other: on a server, Pinrail answers only its runs' requests.
fn name_caller(
    mut request: ureq::http::Request<ureq::SendBody>,
    next: ureq::middleware::MiddlewareNext,
) -> Result<ureq::http::Response<ureq::Body>, ureq::Error> {
    if let Some((command, agent)) = CALLER.get() {
        let headers = request.headers_mut();
        for (name, value) in [(COMMAND_HEADER, command), (AGENT_HEADER, agent)] {
            if let Ok(value) = ureq::http::HeaderValue::from_str(value) {
                headers.insert(name, value);
            }
        }
    }
    let headers = request.headers_mut();
    if !headers.contains_key("authorization")
        && let Ok(token) = std::env::var("PINRAIL_RUN_TOKEN")
        && !token.is_empty()
        && let Ok(value) = ureq::http::HeaderValue::from_str(&format!("Run {token}"))
    {
        headers.insert("authorization", value);
    }
    next.handle(request)
}

#[derive(Debug)]
pub struct ApiError {
    pub status: u16,
    pub body: Value,
    /// What to read or run next, said after the refusal in markdown
    pub hint: Option<String>,
}

impl fmt::Display for ApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let what = if self.status >= 500 {
            "the server failed"
        } else {
            "the server refused the request"
        };
        match self.body["message"].as_str() {
            Some(message) => write!(f, "{what} ({}): {message}", self.status),
            None => write!(f, "{what} ({})", self.status),
        }
    }
}

impl std::error::Error for ApiError {}

pub struct Client {
    agent: Agent,
    base: String,
    /// The person token, for the commands that act as the person.
    person: Option<String>,
}

/// What an install asks the app for.
#[derive(Debug, Default)]
pub struct InstallRequest<'a> {
    pub source: &'a str,
    pub link: bool,
}

/// Posts a hook's report to the session, within `left`, and returns any
/// `additional_context` the app asked the hook to inject into the turn.
/// A hosted run's token goes with it, so the core knows the run.
pub fn post_report(
    base: &str,
    agent: &str,
    session: &str,
    body: &Value,
    run_token: Option<&str>,
    left: Duration,
) -> Option<String> {
    let config = Agent::config_builder()
        .http_status_as_error(false)
        .timeout_global(Some(left))
        .build();
    let mut request = Agent::new_with_config(config)
        .post(format!(
            "{}/api/v1/sessions/{}/{}/reports",
            base.trim_end_matches('/'),
            segment(agent),
            segment(session)
        ))
        .header("content-type", "application/json")
        .header(CLIENT_HEADER, "cli");
    if let Some(token) = run_token {
        request = request.header("authorization", format!("Run {token}"));
    }
    let mut response = request.send(body.to_string()).ok()?;
    if response.status() != 200 {
        return None;
    }
    let text = response.body_mut().read_to_string().ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    value
        .get("additional_context")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

impl Client {
    /// What a request that reached no server says: where it looked, and
    /// what to do about it.
    pub fn unreachable(&self) -> String {
        crate::server::not_answering(&self.base)
    }

    /// A request that failed before an answer came: nothing listening is
    /// said as `unreachable`, and an answer too slow in coming as such, since
    /// the app is running and may still do what it was asked.
    fn failed(&self, error: ureq::Error) -> anyhow::Error {
        use ureq::Timeout;
        let listening = !matches!(
            &error,
            ureq::Error::ConnectionFailed
                | ureq::Error::HostNotFound
                | ureq::Error::Timeout(Timeout::Resolve | Timeout::Connect)
        ) && !matches!(&error, ureq::Error::Io(io) if io.kind() == std::io::ErrorKind::ConnectionRefused);
        let context = match &error {
            ureq::Error::Timeout(_) if listening => format!(
                "the server at {} did not finish answering in time; it is running, so what was asked may still go ahead",
                self.base
            ),
            _ if listening => format!("the connection to the server at {} failed", self.base),
            _ => self.unreachable(),
        };
        anyhow::Error::new(error).context(context)
    }

    /// The longest a single wait poll asks the server to hold the request.
    /// Short on purpose: a poll that lands on a server draining connections
    /// after a restart is abandoned within `POLL_SECS + 5`, not minutes.
    pub const POLL_SECS: u64 = 15;

    /// How long a request may take: 15 seconds, or the seconds the
    /// undocumented PINRAIL_REQUEST_TIMEOUT sets, which the tests shorten.
    fn request_timeout() -> Duration {
        std::env::var("PINRAIL_REQUEST_TIMEOUT")
            .ok()
            .and_then(|v| v.parse().ok())
            .map_or(Duration::from_secs(15), Duration::from_secs)
    }

    pub fn new(base: &str) -> Self {
        Client {
            agent: Self::agent(Self::request_timeout()),
            base: base.trim_end_matches('/').to_string(),
            person: None,
        }
    }

    /// The server's address, such as `http://127.0.0.1:4747`, for attaching
    /// to a terminal, which only Unix supports.
    pub fn base(&self) -> &str {
        &self.base
    }

    /// The client, sending the person token with each request.
    pub fn with_person_token(mut self, token: String) -> Self {
        self.person = Some(token);
        self
    }

    fn person_header<B>(&self, request: ureq::RequestBuilder<B>) -> ureq::RequestBuilder<B> {
        match &self.person {
            Some(token) => request.header("authorization", format!("Bearer {token}")),
            None => request,
        }
    }

    fn agent(timeout: Duration) -> Agent {
        let config = Agent::config_builder()
            .middleware(name_caller)
            .http_status_as_error(false)
            .timeout_connect(Some(Duration::from_secs(5)))
            .timeout_global(Some(timeout))
            .build();
        Agent::new_with_config(config)
    }

    /// True if something answers at /api/v1/info.
    pub fn reachable(&self) -> bool {
        let quick = Agent::config_builder()
            .http_status_as_error(false)
            .timeout_global(Some(Duration::from_secs(2)))
            .build();
        Agent::new_with_config(quick)
            .get(format!("{}/api/v1/info", self.base))
            .call()
            .is_ok()
    }

    pub fn submit(&self, body: &Value) -> Result<Value> {
        self.post("/api/v1/reviews", Some(body))
    }

    /// Records what the agent says it is doing in its session.
    pub fn status(&self, agent: &str, session: &str, body: &Value) -> Result<Value> {
        self.post(
            &format!(
                "/api/v1/sessions/{}/{}/status",
                segment(agent),
                segment(session)
            ),
            Some(body),
        )
    }

    /// Acknowledges the person's messages a status handed over, by id, once
    /// they are printed: they are delivered then. `children` are those the
    /// person sent to agents this session started.
    pub fn acknowledge_messages(
        &self,
        agent: &str,
        session: &str,
        ids: &[i64],
        children: &[i64],
    ) -> Result<()> {
        let mut body = serde_json::json!({ "ids": ids });
        if !children.is_empty() {
            body["child_ids"] = serde_json::json!(children);
        }
        self.post(
            &format!(
                "/api/v1/sessions/{}/{}/messages/ack",
                segment(agent),
                segment(session)
            ),
            Some(&body),
        )
        .map(|_| ())
    }

    /// Sends a plugin's sample as a new review; `body` may give a title,
    /// an origin or who asks.
    pub fn sample(&self, plugin: &str, body: &Value) -> Result<Value> {
        self.post(
            &format!("/api/v1/plugins/{}/sample", segment(plugin)),
            Some(body),
        )
    }

    /// The checks a submission gets, with nothing stored.
    pub fn validate(&self, body: &Value) -> Result<Value> {
        self.post("/api/v1/reviews/validate", Some(body))
    }

    pub fn get_review(&self, id: &str) -> Result<Value> {
        self.get(&format!("/api/v1/reviews/{}", segment(id)), &[])
    }

    pub fn rounds(&self, id: &str) -> Result<Value> {
        self.get(&format!("/api/v1/reviews/{}/rounds", segment(id)), &[])
    }

    pub fn events(&self, id: &str) -> Result<Value> {
        self.get(&format!("/api/v1/reviews/{}/events", segment(id)), &[])
    }

    /// `Some(review)` when the server answered 200 (settled, or pending if it
    /// chose to answer early), `None` on 204. Every poll uses a fresh
    /// connection, so a pooled one to a server that has since gone away is
    /// never reused.
    pub fn wait(&self, id: &str, timeout_secs: u64) -> Result<Option<Value>> {
        let timeout_secs = timeout_secs.min(Self::POLL_SECS);
        let url = format!(
            "{}/api/v1/reviews/{}/wait?timeout={timeout_secs}",
            self.base,
            segment(id)
        );
        let agent = Self::agent(Duration::from_secs(timeout_secs + 5));
        let mut resp = agent.get(&url).call().context("connecting to the server")?;
        match resp.status().as_u16() {
            204 => Ok(None),
            status => Ok(Some(Self::body(status, &mut resp)?)),
        }
    }

    /// A long poll of `path`, which the server holds for up to
    /// `timeout_secs` (at most `POLL_SECS`): `Some` with the body when it
    /// answers 200, `None` on 204. Each poll uses a fresh connection, as
    /// `wait` does.
    pub fn long_poll(
        &self,
        path: &str,
        query: &[(&str, String)],
        timeout_secs: u64,
    ) -> Result<Option<Value>> {
        let timeout_secs = timeout_secs.min(Self::POLL_SECS);
        let agent = Self::agent(Duration::from_secs(timeout_secs + 5));
        let mut req = agent
            .get(format!("{}{path}", self.base))
            .query("timeout", timeout_secs.to_string());
        for (k, v) in query {
            req = req.query(*k, v);
        }
        let mut resp = req.call().map_err(|e| self.failed(e))?;
        match resp.status().as_u16() {
            204 => Ok(None),
            status => Ok(Some(Self::body(status, &mut resp)?)),
        }
    }

    /// Decides a review. `by` is the agent the CLI runs under and
    /// `session` its session, which the app records with the decision.
    pub fn decide(
        &self,
        id: &str,
        data: Value,
        note: Option<String>,
        by: Option<String>,
        session: Option<String>,
    ) -> Result<Value> {
        let mut body = serde_json::json!({ "data": data });
        if let Some(by) = by {
            body["by"] = Value::String(by);
        }
        if let Some(note) = note {
            body["agent_note"] = Value::String(note);
        }
        if let Some(session) = session {
            body["session"] = Value::String(session);
        }
        self.post(
            &format!("/api/v1/reviews/{}/decision", segment(id)),
            Some(&body),
        )
    }

    /// Withdraws a review, recording `by` and `session` as for a discard.
    pub fn withdraw(
        &self,
        id: &str,
        reason: Option<String>,
        by: Option<String>,
        session: Option<String>,
    ) -> Result<Value> {
        let mut body = serde_json::Map::new();
        if let Some(session) = session {
            body.insert("session".into(), Value::String(session));
        }
        if let Some(reason) = reason {
            body.insert("reason".into(), Value::String(reason));
        }
        if let Some(by) = by {
            body.insert("by".into(), Value::String(by));
        }
        let body = (!body.is_empty()).then_some(Value::Object(body));
        self.post(
            &format!("/api/v1/reviews/{}/withdraw", segment(id)),
            body.as_ref(),
        )
    }

    /// Discards a review, recording `session` as for a decision.
    pub fn discard(
        &self,
        id: &str,
        reason: Option<String>,
        by: Option<String>,
        session: Option<String>,
    ) -> Result<Value> {
        let mut body = serde_json::Map::new();
        if let Some(session) = session {
            body.insert("session".into(), Value::String(session));
        }
        if let Some(reason) = reason {
            body.insert("reason".into(), Value::String(reason));
        }
        if let Some(by) = by {
            body.insert("by".into(), Value::String(by));
        }
        let body = (!body.is_empty()).then_some(Value::Object(body));
        self.post(
            &format!("/api/v1/reviews/{}/discard", segment(id)),
            body.as_ref(),
        )
    }

    pub fn list(&self, query: &[(&str, String)]) -> Result<Value> {
        self.get("/api/v1/reviews", query)
    }

    pub fn plugins(&self) -> Result<Value> {
        self.get("/api/v1/plugins", &[])
    }

    /// Installs the plugin a folder or a zip holds; the plugin's row.
    pub fn plugins_install(&self, request: &InstallRequest) -> Result<Value> {
        let body = serde_json::json!({
            "source": request.source,
            "link": request.link,
        });
        self.post("/api/v1/plugins/install", Some(&body))
    }

    /// Installs the official plugin an id names, `forgeplane/<name>` or a
    /// bare name; the plugin's row.
    pub fn plugins_install_official(&self, id: &str) -> Result<Value> {
        let body = serde_json::json!({ "id": id });
        self.post("/api/v1/plugins/install", Some(&body))
    }

    /// Allows the skill of a plugin copied from a folder or a zip to reach
    /// the agents, or stops it: the plugin's row.
    pub fn plugins_allow_skill(&self, name: &str, allowed: bool) -> Result<Value> {
        let url = format!("{}/api/v1/plugins/{}/skill", self.base, segment(name));
        let mut resp = self
            .agent
            .patch(&url)
            .header(CLIENT_HEADER, "cli")
            .send_json(serde_json::json!({ "allowed": allowed }))
            .map_err(|e| self.failed(e))?;
        Self::body(resp.status().as_u16(), &mut resp)
    }

    pub fn plugins_remove(&self, name: &str) -> Result<Value> {
        self.delete(&format!("/api/v1/plugins/{}", segment(name)))
    }

    /// A file of a plugin's skill, SKILL.md unless `file` names another.
    pub fn plugins_skill(&self, name: &str, file: Option<&str>) -> Result<Value> {
        let query: Vec<(&str, String)> =
            file.map(|f| ("file", f.to_string())).into_iter().collect();
        self.get(&format!("/api/v1/plugins/{}/skill", segment(name)), &query)
    }

    pub fn plugins_describe(&self, name: &str) -> Result<Value> {
        self.get(&format!("/api/v1/plugins/{}/describe", segment(name)), &[])
    }

    /// The review rendered as markdown by the server, opening the way a
    /// command's output does.
    pub fn review_markdown(&self, id: &str) -> Result<String> {
        let mut resp = self
            .agent
            .get(format!("{}/api/v1/reviews/{}", self.base, segment(id)))
            .query("format", "markdown")
            .query("head", "command")
            .call()
            .map_err(|e| self.failed(e))?;
        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            // body() turns every status outside 2xx into the server's error
            return Err(Self::body(status, &mut resp)
                .err()
                .unwrap_or_else(|| anyhow::anyhow!("the server answered {status}")));
        }
        resp.body_mut()
            .read_to_string()
            .context("reading the response")
    }

    /// Whether the app already has the file with this hash.
    pub fn attachment_stored(&self, sha256: &str) -> Result<bool> {
        let resp = self
            .agent
            .head(format!("{}/api/v1/attachments/{sha256}", self.base))
            .call()
            .map_err(|e| self.failed(e))?;
        match resp.status().as_u16() {
            200 => Ok(true),
            404 => Ok(false),
            status => {
                anyhow::bail!("the server answered {status} to HEAD /api/v1/attachments/{sha256}")
            }
        }
    }

    /// Uploads a file's bytes under their hash. An upload may take a
    /// while, so it gets a clock of its own rather than the usual 15 s.
    pub fn upload_attachment(
        &self,
        sha256: &str,
        size: u64,
        mut body: impl std::io::Read,
    ) -> Result<Value> {
        let mut resp = Self::agent(Duration::from_secs(60 * 60))
            .put(format!("{}/api/v1/attachments/{sha256}", self.base))
            .header("content-type", "application/octet-stream")
            .header("content-length", size.to_string())
            .send(ureq::SendBody::from_reader(&mut body))
            .map_err(|e| self.failed(e))?;
        Self::body(resp.status().as_u16(), &mut resp)
    }

    /// Streams a file a review carries into `out`.
    pub fn download_attachment(
        &self,
        id: &str,
        name: &str,
        out: &mut impl std::io::Write,
    ) -> Result<u64> {
        let path = format!(
            "/api/v1/reviews/{}/attachments/{}",
            segment(id),
            segment(name)
        );
        self.download(&path, out)
    }

    /// Streams the file at `path`, such as a review's attachment or a work
    /// item's file, into `out`.
    pub fn download(&self, path: &str, out: &mut impl std::io::Write) -> Result<u64> {
        let mut resp = Self::agent(Duration::from_secs(60 * 60))
            .get(format!("{}{path}", self.base))
            .call()
            .map_err(|e| self.failed(e))?;
        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            return Self::body(status, &mut resp).map(|_| 0);
        }
        std::io::copy(&mut resp.body_mut().as_reader(), out).context("reading the file")
    }

    /// A read of the browser tabs shared with the agent's session, answered
    /// within `within`. A run that Pinrail hosts sends its token, so the
    /// app refuses it another session's tabs.
    pub fn browser_get(
        &self,
        agent: &str,
        session: &str,
        rest: &str,
        query: &[(&str, String)],
        within: Duration,
    ) -> Result<Value> {
        let url = format!("{}{}/{rest}", self.base, browser_path(agent, session));
        let mut request = Self::agent(within).get(&url);
        for (key, value) in query {
            request = request.query(*key, value);
        }
        let mut resp = request.call().map_err(|e| self.failed(e))?;
        Self::body(resp.status().as_u16(), &mut resp)
    }

    /// A command on a browser tab shared with the agent's session: its
    /// result, and the bytes of a screenshot when it is one.
    pub fn browser_command(
        &self,
        agent: &str,
        session: &str,
        body: &Value,
        within: Duration,
    ) -> Result<(Value, Option<Vec<u8>>)> {
        let url = format!("{}{}/commands", self.base, browser_path(agent, session));
        let request = Self::agent(within).post(&url).header(CLIENT_HEADER, "cli");
        let mut resp = request.send_json(body).map_err(|e| self.failed(e))?;
        let status = resp.status().as_u16();
        let png = resp
            .headers()
            .get("content-type")
            .is_some_and(|kind| kind == "image/png");
        if !png || !(200..300).contains(&status) {
            return Ok((Self::body(status, &mut resp)?, None));
        }
        let result = resp
            .headers()
            .get("x-pinrail-result")
            .and_then(|result| serde_json::from_slice(result.as_bytes()).ok())
            .unwrap_or_else(|| serde_json::json!({}));
        let bytes = resp
            .body_mut()
            .read_to_vec()
            .context("reading the screenshot")?;
        Ok((result, Some(bytes)))
    }

    pub(crate) fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Value> {
        let mut req = self.person_header(self.agent.get(format!("{}{path}", self.base)));
        for (k, v) in query {
            req = req.query(*k, v);
        }
        let mut resp = req.call().map_err(|e| self.failed(e))?;
        Self::body(resp.status().as_u16(), &mut resp)
    }

    pub(crate) fn post(&self, path: &str, body: Option<&Value>) -> Result<Value> {
        self.post_with(&self.agent, path, body)
    }

    pub(crate) fn patch(&self, path: &str, body: &Value) -> Result<Value> {
        let mut resp = self
            .person_header(self.agent.patch(format!("{}{path}", self.base)))
            .header(CLIENT_HEADER, "cli")
            .send_json(body)
            .map_err(|e| self.failed(e))?;
        Self::body(resp.status().as_u16(), &mut resp)
    }

    fn post_with(&self, agent: &Agent, path: &str, body: Option<&Value>) -> Result<Value> {
        let url = format!("{}{path}", self.base);
        // the app records which client made a decision or a discard
        let request = self.person_header(agent.post(&url).header(CLIENT_HEADER, "cli"));
        let mut resp = match body {
            Some(json) => request.send_json(json),
            // the server refuses a write that does not say it is JSON, even an empty one
            None => request
                .header("content-type", "application/json")
                .send_empty(),
        }
        .map_err(|e| self.failed(e))?;
        Self::body(resp.status().as_u16(), &mut resp)
    }

    /// A write without a body, which the server refuses unless it says it is
    /// JSON.
    pub(crate) fn put(&self, path: &str) -> Result<Value> {
        let mut resp = self
            .person_header(self.agent.put(format!("{}{path}", self.base)))
            .header(CLIENT_HEADER, "cli")
            .header("content-type", "application/json")
            .send_empty()
            .map_err(|e| self.failed(e))?;
        Self::body(resp.status().as_u16(), &mut resp)
    }

    pub(crate) fn delete(&self, path: &str) -> Result<Value> {
        let mut resp = self
            .person_header(self.agent.delete(format!("{}{path}", self.base)))
            .call()
            .map_err(|e| self.failed(e))?;
        Self::body(resp.status().as_u16(), &mut resp)
    }

    fn body(status: u16, resp: &mut ureq::http::Response<ureq::Body>) -> Result<Value> {
        let text = resp
            .body_mut()
            .read_to_string()
            .context("reading the response")?;
        let value: Value = if text.trim().is_empty() {
            Value::Null
        } else {
            match serde_json::from_str(&text) {
                Ok(value) => value,
                // a refusal in plain text (from something in front of the
                // server, or an older one) is still a refusal, not bad JSON
                Err(_) if !(200..300).contains(&status) => {
                    serde_json::json!({ "error": "http", "message": text.trim(), "violations": [] })
                }
                Err(_) => anyhow::bail!("the server sent invalid JSON: {text}"),
            }
        };
        if (200..300).contains(&status) {
            Ok(value)
        } else {
            Err(ApiError {
                status,
                body: value,
                hint: None,
            }
            .into())
        }
    }
}

/// The routes of the browser tabs shared with a session.
fn browser_path(agent: &str, session: &str) -> String {
    format!(
        "/api/v1/sessions/{}/{}/browser",
        segment(agent),
        segment(session)
    )
}

/// A value as one path segment: an id or a name, whatever it holds, never
/// a query or another route.
pub(crate) fn segment(value: &str) -> String {
    value
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'.' | b'-' | b'_' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}
