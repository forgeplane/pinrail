//! End-to-end tests of the binary against a small scripted HTTP server, so
//! the exit codes and the wait loop are exercised without a real pinrail.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;

type Handler = Box<dyn FnMut(&str, &str, &str) -> (u16, String) + Send>;

struct MockServer {
    url: String,
    requests: Arc<Mutex<Vec<String>>>,
    /// The Authorization header of each request that had one.
    authorizations: Arc<Mutex<Vec<String>>>,
}

impl MockServer {
    fn start(handler: Handler) -> Self {
        Self::start_on(TcpListener::bind("127.0.0.1:0").unwrap(), handler)
    }

    fn start_on(listener: TcpListener, handler: Handler) -> Self {
        let url = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let authorizations = Arc::new(Mutex::new(Vec::new()));
        let seen = requests.clone();
        let auth = authorizations.clone();
        let handler = Arc::new(Mutex::new(handler));
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(stream) = stream else { break };
                let handler = handler.clone();
                let (seen, auth) = (seen.clone(), auth.clone());
                thread::spawn(move || serve_one(stream, handler, seen, auth));
            }
        });
        MockServer {
            url,
            requests,
            authorizations,
        }
    }

    fn authorizations(&self) -> Vec<String> {
        self.authorizations.lock().unwrap().clone()
    }

    fn requests(&self) -> Vec<String> {
        self.requests.lock().unwrap().clone()
    }
}

fn serve_one(
    mut stream: TcpStream,
    handler: Arc<Mutex<Handler>>,
    seen: Arc<Mutex<Vec<String>>>,
    auth: Arc<Mutex<Vec<String>>>,
) {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut line = String::new();
    if reader.read_line(&mut line).unwrap_or(0) == 0 {
        return;
    }
    let mut parts = line.split_whitespace();
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("").to_string();
    let mut content_length = 0usize;
    let mut json = false;
    loop {
        let mut header = String::new();
        reader.read_line(&mut header).unwrap();
        if header.trim().is_empty() {
            break;
        }
        if let Some(v) = header.to_ascii_lowercase().strip_prefix("content-length:") {
            content_length = v.trim().parse().unwrap_or(0);
        }
        if header.to_ascii_lowercase().starts_with("authorization:") {
            auth.lock()
                .unwrap()
                .push(header["authorization:".len()..].trim().to_string());
        }
        if let Some(v) = header.to_ascii_lowercase().strip_prefix("content-type:") {
            json = v.trim().starts_with("application/json");
        }
    }
    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        reader.read_exact(&mut body).unwrap();
    }
    let body = String::from_utf8_lossy(&body).to_string();
    seen.lock().unwrap().push(format!("{method} {path}"));
    // as the server does: a write that does not say it is JSON is refused, empty or not
    let (status, response) = if (method == "POST" || method == "PATCH") && !json {
        (
            415,
            r#"{"error":"unsupported_media_type","message":"not JSON","violations":[]}"#
                .to_string(),
        )
    } else {
        handler.lock().unwrap()(&method, &path, &body)
    };
    let reason = match status {
        200 => "OK",
        201 => "Created",
        204 => "No Content",
        404 => "Not Found",
        409 => "Conflict",
        413 => "Payload Too Large",
        415 => "Unsupported Media Type",
        422 => "Unprocessable Entity",
        _ => "Status",
    };
    let _ = write!(
        stream,
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        response.len(),
        response
    );
    let _ = stream.flush();
}

/// The command as a script runs it: JSON, which most tests read back. A
/// test of the markdown an agent reads gives `--markdown`, which this takes
/// out of the arguments and turns into the default output.
fn pinrail() -> Command {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_pinrail"));
    cmd.env_remove("PINRAIL_URL")
        .env_remove("PINRAIL_SERVER_CMD")
        .env_remove("PINRAIL_VERBOSE")
        // the agent running the tests is not the one the tests are about
        .env_remove("AI_AGENT")
        .env_remove("AGENT")
        .env_remove("CLAUDECODE")
        .env_remove("CLAUDE_CODE_ENTRYPOINT")
        .env_remove("CODEX_THREAD_ID")
        .env_remove("CODEX_SANDBOX")
        .env_remove("CODEX_CI")
        .env_remove("CURSOR_AGENT")
        .env_remove("CURSOR_CONVERSATION_ID")
        .env_remove("ANTIGRAVITY_AGENT")
        .env_remove("ANTIGRAVITY_CONVERSATION_ID")
        .env_remove("OPENCODE")
        .env_remove("OPENCODE_PID")
        .env_remove("OPENCODE_CLIENT")
        .env_remove("GROK_AGENT")
        .env_remove("GROK_SESSION_ID")
        .env_remove("PI_CODING_AGENT")
        .env_remove("PI_SESSION_ID")
        .env_remove("GOOSE_TERMINAL")
        .env_remove("AGENT_SESSION_ID")
        .env_remove("AMP_CURRENT_THREAD_ID")
        .env_remove("COPILOT_CLI")
        .env_remove("COPILOT_AGENT_SESSION_ID")
        .env_remove("KIRO_SESSION_ID")
        .env_remove("AUGMENT_AGENT")
        .env_remove("CLINE_ACTIVE")
        .env_remove("CLINE_WRAPPER_PATH")
        .env_remove("HERMES_SESSION_ID")
        .env_remove("CLAUDE_CODE_SESSION_ID")
        .env_remove("CODEX_SESSION_ID")
        .env_remove("OPENCODE_SESSION_ID")
        .env_remove("CLAUDE_PID")
        .env_remove("PINRAIL_RUN_TOKEN")
        .env("PINRAIL_JSON", "1");
    cmd.stdin(Stdio::null());
    cmd
}

fn run(server: &MockServer, args: &[&str]) -> (i32, String, String) {
    // outside any git checkout, so no origin is filled from one
    run_in(server, &std::env::temp_dir(), args)
}

fn run_in(server: &MockServer, dir: &std::path::Path, args: &[&str]) -> (i32, String, String) {
    let markdown = args.contains(&"--markdown");
    let args: Vec<&str> = args
        .iter()
        .copied()
        .filter(|a| *a != "--markdown")
        .collect();
    let mut cmd = pinrail();
    if markdown {
        cmd.env_remove("PINRAIL_JSON");
    }
    let out = cmd
        .args(&args)
        .current_dir(dir)
        .env("PINRAIL_URL", &server.url)
        .output()
        .unwrap();
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    )
}

/// The request without the folder the CLI adds to every origin, which
/// depends on where the test runs; an origin left empty goes too.
fn without_folder(mut body: serde_json::Value) -> serde_json::Value {
    if let Some(origin) = body.get_mut("origin").and_then(|o| o.as_object_mut()) {
        origin.remove("folder");
        if origin.is_empty() {
            body.as_object_mut().unwrap().remove("origin");
        }
    }
    body
}

fn review(status: &str) -> String {
    let decision = if status == "decided" {
        r#"{"decided_by":"tester","decided_at":"2026-09-11T10:00:00Z","data":{"decisions":[{"id":1,"action":"accept"}],"undecided":[]}}"#
    } else {
        "null"
    };
    format!(
        r#"{{"id":"r_1","plugin":"list","title":"t","status":"{status}","decision":{decision},"payload":{{}}}}"#
    )
}

#[test]
fn submit_prints_the_review_and_its_id_on_stderr() {
    let server = MockServer::start(Box::new(|method, path, body| {
        assert_eq!((method, path), ("POST", "/api/v1/reviews"));
        let sent: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(sent["plugin"], "list");
        assert_eq!(sent["title"], "MR !42");
        assert_eq!(sent["origin"]["repo"], "acme");
        assert_eq!(sent["origin"]["ref"], "42");
        assert_eq!(sent["payload"]["groups"], serde_json::json!([]));
        assert_eq!(sent["requested_by"], "agent");
        (201, review("pending"))
    }));
    let dir = tempdir();
    std::fs::write(dir.join("p.json"), r#"{"groups":[]}"#).unwrap();

    let (code, stdout, stderr) = run(
        &server,
        &[
            "submit",
            "list",
            "--title",
            "MR !42",
            "--origin",
            "repo=acme,ref=42",
            "--data",
            dir.join("p.json").to_str().unwrap(),
            "--requested-by",
            "agent",
            "--no-start",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.starts_with(r#"{"id":"r_1""#), "{stdout}");
    assert_eq!(stderr, "pinrail: review r_1 submitted\n");
}

#[test]
fn submit_wait_loops_through_204_then_prints_the_decision_and_writes_the_file() {
    let mut polls = 0;
    let server = MockServer::start(Box::new(move |method, path, _| match (method, path) {
        ("POST", "/api/v1/reviews") => (201, review("pending")),
        ("GET", p) if p.starts_with("/api/v1/reviews/r_1/wait") => {
            polls += 1;
            if polls < 3 {
                (204, String::new())
            } else {
                (200, review("decided"))
            }
        }
        other => panic!("unexpected {other:?}"),
    }));
    let dir = tempdir();
    let out = dir.join("mr-42.decisions.json");

    let (code, stdout, stderr) = run(
        &server,
        &[
            "submit",
            "list",
            "--title",
            "t",
            "--wait",
            "--decision-out",
            out.to_str().unwrap(),
            "--no-start",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    let envelope: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(envelope["status"], "decided");
    let written = std::fs::read_to_string(&out).unwrap();
    assert_eq!(
        written,
        "{\n  \"decisions\": [\n    {\n      \"id\": 1,\n      \"action\": \"accept\"\n    }\n  ],\n  \"undecided\": []\n}\n"
    );
    assert_eq!(
        server
            .requests()
            .iter()
            .filter(|r| r.contains("/wait"))
            .count(),
        3
    );
}

#[test]
fn wait_exits_3_when_the_review_is_withdrawn() {
    let server = MockServer::start(Box::new(|_, _, _| (200, review("withdrawn"))));
    let (code, stdout, stderr) = run(&server, &["wait", "r_1"]);
    assert_eq!(code, 3);
    assert!(stdout.contains(r#""status":"withdrawn""#));
    assert!(stderr.contains("was withdrawn"), "{stderr}");
}

#[test]
fn wait_exits_4_on_timeout() {
    let server = MockServer::start(Box::new(|_, path, _| {
        assert!(path.starts_with("/api/v1/reviews/r_1/wait?timeout="));
        (204, String::new())
    }));
    let (code, stdout, stderr) = run(&server, &["wait", "r_1", "--timeout", "1"]);
    assert_eq!(code, 4, "{stderr}");
    assert!(stdout.is_empty());
    assert!(stderr.contains("timed out"), "{stderr}");
}

#[test]
fn wait_survives_the_server_going_away_and_coming_back() {
    // the server answers once, then drops a connection unanswered, as one
    // going down does; the CLI must retry and finish when it answers again.
    // The port stays held throughout, so nothing else can take it meanwhile.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let url = format!("http://{addr}");
    thread::spawn(move || {
        let answer = |stream, status, body: String| {
            let handler: Arc<Mutex<Handler>> =
                Arc::new(Mutex::new(Box::new(move |_, _, _| (status, body.clone()))));
            serve_one(
                stream,
                handler,
                Arc::new(Mutex::new(Vec::new())),
                Arc::new(Mutex::new(Vec::new())),
            );
        };
        answer(listener.accept().unwrap().0, 204, String::new());
        drop(listener.accept().unwrap().0);
        answer(listener.accept().unwrap().0, 200, review("decided"));
    });

    let out = pinrail()
        .args(["wait", "r_1", "--timeout", "20"])
        .env("PINRAIL_URL", &url)
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "{stderr}");
    assert!(
        stderr.contains("retrying until the server is back"),
        "{stderr}"
    );
    assert!(String::from_utf8_lossy(&out.stdout).contains(r#""status":"decided""#));
}

#[test]
fn refused_requests_exit_2_with_the_body_on_stderr() {
    let server = MockServer::start(Box::new(|_, _, _| {
        (422, r#"{"error":"invalid","message":"validation failed","violations":[{"path":"/title","message":"is required"}]}"#.into())
    }));
    let (code, stdout, stderr) = run(&server, &["submit", "list", "--title", "", "--no-start"]);
    assert_eq!(code, 2);
    assert!(stdout.is_empty());
    assert!(stderr.contains(r#""path":"/title""#), "{stderr}");

    let server = MockServer::start(Box::new(|_, _, _| {
        (
            404,
            r#"{"error":"not_found","message":"review r_x not found","violations":[]}"#.into(),
        )
    }));
    let (code, _, stderr) = run(&server, &["show", "r_x"]);
    assert_eq!(code, 2);
    assert!(stderr.contains("not_found"));
}

#[test]
fn open_refuses_a_review_the_app_does_not_have_before_opening_anything() {
    let server = MockServer::start(Box::new(|method, path, _| {
        assert_eq!((method, path), ("GET", "/api/v1/reviews/r_x"));
        (
            404,
            r#"{"error":"not_found","message":"review r_x not found","violations":[]}"#.into(),
        )
    }));
    let (code, stdout, stderr) = run(&server, &["open", "r_x", "--markdown"]);
    assert_eq!(code, 2);
    assert!(stdout.is_empty(), "{stdout}");
    assert_eq!(stderr, "pinrail: refused: review r_x not found\n");
    assert_eq!(server.requests().len(), 1);
}

#[test]
fn a_review_carries_the_session_of_the_agent_the_cli_runs_under() {
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        seen.lock().unwrap().push(body["session"].clone());
        (201, review("pending"))
    }));
    let submit = |envs: &[(&str, &str)]| {
        let mut cmd = pinrail();
        cmd.args(["submit", "list", "--title", "t", "--no-start"])
            .env("PINRAIL_URL", &server.url)
            .current_dir(std::env::temp_dir());
        for (k, v) in envs {
            cmd.env(k, v);
        }
        let out = cmd.output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    submit(&[("CLAUDECODE", "1"), ("CLAUDE_CODE_SESSION_ID", "c-1")]);
    submit(&[("CODEX_SANDBOX", "seatbelt"), ("CODEX_SESSION_ID", "x-2")]);
    submit(&[("OPENCODE", "1"), ("OPENCODE_SESSION_ID", "o-3")]);
    submit(&[("GROK_AGENT", "1"), ("GROK_SESSION_ID", "g-4")]);
    submit(&[
        ("ANTIGRAVITY_AGENT", "1"),
        ("ANTIGRAVITY_CONVERSATION_ID", "a-5"),
    ]);
    submit(&[("PI_CODING_AGENT", "true"), ("PI_SESSION_ID", "p-7")]);
    submit(&[("AGENT_SESSION_ID", "20260217_5")]);
    submit(&[("AMP_CURRENT_THREAD_ID", "T-8")]);
    submit(&[("COPILOT_CLI", "1"), ("COPILOT_AGENT_SESSION_ID", "s-9")]);
    submit(&[("KIRO_SESSION_ID", "k-10")]);
    submit(&[("AI_AGENT", "hermes-agent"), ("HERMES_SESSION_ID", "h-11")]);
    // another agent's session is not this review's
    submit(&[("CLAUDECODE", "1"), ("CODEX_SESSION_ID", "x-6")]);
    submit(&[]);
    assert_eq!(
        *sent.lock().unwrap(),
        [
            serde_json::json!("c-1"),
            serde_json::json!("x-2"),
            serde_json::json!("o-3"),
            serde_json::json!("g-4"),
            serde_json::json!("a-5"),
            serde_json::json!("p-7"),
            serde_json::json!("20260217_5"),
            serde_json::json!("T-8"),
            serde_json::json!("s-9"),
            serde_json::json!("k-10"),
            serde_json::json!("h-11"),
            serde_json::Value::Null,
            serde_json::Value::Null,
        ]
    );
}

#[test]
fn a_review_is_requested_by_the_agent_the_cli_runs_under_unless_told() {
    let sent = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        seen.lock().unwrap().push(
            body["requested_by"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
        );
        (201, review("pending"))
    }));
    let submit = |envs: &[(&str, &str)], extra: &[&str]| {
        let mut cmd = pinrail();
        cmd.args(["submit", "list", "--title", "t", "--no-start"])
            .args(extra)
            .env("PINRAIL_URL", &server.url)
            .current_dir(std::env::temp_dir());
        for (k, v) in envs {
            cmd.env(k, v);
        }
        let out = cmd.output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    submit(&[("CLAUDECODE", "1")], &[]);
    submit(&[("AI_AGENT", "claude-code_2-1-281_agent")], &[]);
    submit(&[("CODEX_SANDBOX", "seatbelt")], &[]);
    submit(&[], &[]);
    submit(&[("CLAUDECODE", "1")], &["--requested-by", "pr-reviewer"]);
    submit(
        &[("CLAUDECODE", "1"), ("PINRAIL_REQUESTED_BY", "nightly")],
        &[],
    );
    assert_eq!(
        *sent.lock().unwrap(),
        [
            "claude-code",
            "claude-code",
            "codex",
            "pinrail-cli",
            "pr-reviewer",
            "nightly"
        ]
    );
}

#[test]
fn unknown_origin_keys_are_dropped_with_a_warning() {
    let server = MockServer::start(Box::new(|method, path, body| {
        assert_eq!((method, path), ("POST", "/api/v1/reviews"));
        let sent = without_folder(serde_json::from_str(body).unwrap());
        assert_eq!(
            sent["origin"],
            serde_json::json!({"repo": "acme", "ref": "42"})
        );
        (201, review("pending"))
    }));
    let dir = tempdir();
    std::fs::write(
        dir.join("r.json"),
        r#"{"plugin":"list","title":"t","origin":{"repo":"acme","team":"core"}}"#,
    )
    .unwrap();

    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "list",
            "--title",
            "t",
            "--origin",
            "repo=acme,ref=42,agnet=codex",
            "--no-start",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert!(stderr.contains("pinrail: warning: origin key agnet dropped: the app keeps repo, ref, workflow, run_id, url, folder\n"), "{stderr}");

    // from a request file too
    let (_, _, stderr) = run(
        &server,
        &[
            "submit",
            "--request",
            dir.join("r.json").to_str().unwrap(),
            "--origin",
            "repo=acme,ref=42",
            "--no-start",
        ],
    );
    assert!(
        !stderr.contains("warning"),
        "the flag replaced the file's origin: {stderr}"
    );
    let server2 = MockServer::start(Box::new(|_, _, body| {
        let sent = without_folder(serde_json::from_str(body).unwrap());
        assert_eq!(sent["origin"], serde_json::json!({"repo": "acme"}));
        (201, review("pending"))
    }));
    let (code, _, stderr) = run(
        &server2,
        &[
            "submit",
            "--request",
            dir.join("r.json").to_str().unwrap(),
            "--no-start",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert!(stderr.contains("origin key team dropped"), "{stderr}");
}

#[test]
fn withdrawing_a_review_that_has_ended_prints_how_it_ended() {
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("POST", "/api/v1/reviews/r_1/withdraw") => (
            409,
            r#"{"error":"not_pending","message":"review r_1 is no longer pending","violations":[]}"#.into(),
        ),
        ("GET", "/api/v1/reviews/r_1") => (
            200,
            r#"{"id":"r_1","status":"decided","decision":{"data":{"answers":[{"id":"q1","yes":true}]}}}"#.into(),
        ),
        ("GET", p) if p.starts_with("/api/v1/reviews/r_1?format=markdown") => {
            (200, "r_1 · decided · Commit it?\n\n1. Commit it?\nyes\n".into())
        }
        other => panic!("unexpected {other:?}"),
    }
    }));
    let (code, stdout, stderr) = run(
        &server,
        &[
            "withdraw",
            "r_1",
            "--reason",
            "Approved in chat",
            "--markdown",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stderr,
        "pinrail: review r_1 was already decided, so it is not withdrawn\n"
    );
    assert_eq!(stdout, "r_1 · decided · Commit it?\n\n1. Commit it?\nyes\n");
}

#[test]
fn show_decision_prints_only_the_decision_and_the_note() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", "/api/v1/reviews/r_1") => (
            200,
            r#"{"id":"r_1","status":"decided","payload":{"frames":[]},"agent_note":"Ship it",
                "decision":{"decided_by":"pnezis","data":{"verdict":"approve","frames":[]}}}"#
                .into(),
        ),
        other => panic!("unexpected {other:?}"),
    }));
    let (code, stdout, stderr) = run(&server, &["show", "r_1", "--decision"]);
    assert_eq!(code, 0, "{stderr}");
    let printed: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(
        printed,
        serde_json::json!({
            "status": "decided",
            "data": {"verdict": "approve", "frames": []},
            "note": "Ship it",
        })
    );
}

#[test]
fn sessions_lists_each_session_with_its_state_and_last_status() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", "/api/v1/sessions?limit=20&agent=codex&attention=needs_you%2Cidle") => (
            200,
            r#"{"total": 3, "sessions": [
                {"id": "ses_1", "agent": "codex", "name": null, "generated_name": "Amber Iron",
                 "attention": "needs_you", "repo": "forgeplane/pinrail", "folder": "/code/pinrail",
                 "waiting": {"questions": 1, "reviews": 1},
                 "status": {"text": "Running the tests"}},
                {"id": "ses_2", "agent": "codex", "name": "Docs", "generated_name": "Calm Neon",
                 "attention": "idle", "repo": null, "folder": "/tmp/docs",
                 "waiting": {"questions": 0, "reviews": 0}, "status": null}
            ]}"#
            .into(),
        ),
        other => panic!("unexpected {other:?}"),
    }));
    let (code, stdout, stderr) = run(
        &server,
        &[
            "sessions",
            "--agent",
            "codex",
            "--state",
            "needs_you,idle",
            "--markdown",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "- Amber Iron (ses_1) · codex · needs you · forgeplane/pinrail · 2 waiting on the person\n\
         \x20 Running the tests\n\
         - Docs (ses_2) · codex · idle · /tmp/docs\n\
         \n2 of 3 sessions; --limit lists more.\n"
    );
}

#[test]
fn agents_lists_the_connected_agents_pinrail_can_start() {
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("GET", "/api/v1/agents/startable") | ("GET", "/api/v1/agents/startable?fresh=true") => (
            200,
            r#"{"checked_at": "2026-12-06T18:00:00Z", "agents": [
                {"id": "claude-code", "name": "Claude Code", "installed": true, "version": "2.3.1", "connected": true},
                {"id": "codex", "name": "Codex", "installed": true, "version": null, "connected": true},
                {"id": "cursor", "name": "Cursor", "installed": true, "version": "2026.1", "connected": false},
                {"id": "pi", "name": "Pi", "installed": false, "version": null, "connected": true}
            ]}"#
            .into(),
        ),
        other => panic!("unexpected {other:?}"),
    }
    }));
    for args in [
        &["agents", "--markdown"][..],
        &["agents", "--refresh", "--markdown"][..],
    ] {
        let (code, stdout, stderr) = run(&server, args);
        assert_eq!(code, 0, "{stderr}");
        assert_eq!(
            stdout,
            "- claude-code · Claude Code · 2.3.1\n\
             - codex · Codex · installed\n\
             - pi · Pi · not installed\n"
        );
    }
    assert_eq!(
        server.requests(),
        [
            "GET /api/v1/agents/startable",
            "GET /api/v1/agents/startable?fresh=true"
        ]
    );
}

/// A session's thread as the app answers for `session show`: two stages,
/// the second done, with notes in each, and one question still waiting.
const THREAD: &str = r#"{
    "session": {"id": "ses_1", "agent": "codex", "name": null, "generated_name": "Amber Iron",
                "title": "Fix the session cache", "attention": "finished",
                "repo": "forgeplane/pinrail", "folder": "/code/pinrail"},
    "statuses": [
        {"id": 1, "kind": "start", "text": "Find the cause", "at": "2026-12-06T18:03:00Z"},
        {"id": 2, "kind": "note", "text": "An old note.", "at": "2026-12-06T18:10:00Z"},
        {"id": 3, "kind": "start", "text": "Fix the session cache", "at": "2026-12-06T18:15:00Z"},
        {"id": 4, "kind": "note", "text": "Changed `cache.rs`.\n\nTests pass.", "at": "2026-12-06T18:39:00Z"},
        {"id": 5, "kind": "done", "text": "Committed 3f2a1c", "at": "2026-12-06T18:40:00Z"}
    ],
    "items": [
        {"id": "r_1", "kind": "review", "plugin": "code-review", "status": "approved",
         "title": "Fix the cache", "created_at": "2026-12-06T18:30:00Z"},
        {"id": "r_2", "kind": "question", "status": "pending",
         "title": "Keep the old cache?", "created_at": "2026-12-06T18:35:00Z"}
    ]
}"#;

#[test]
fn session_show_prints_the_state_the_stage_what_waits_and_the_stage_s_notes() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", "/api/v1/runs/run_1") => (
            200,
            r#"{"id": "run_1", "session": {"agent": "codex", "id": "ses_1"}}"#.into(),
        ),
        ("GET", "/api/v1/sessions/codex/ses_1?parts=statuses%2Citems%2Cmessages") => {
            (200, THREAD.into())
        }
        other => panic!("unexpected {other:?}"),
    }));
    let out = pinrail()
        .args(["session", "show", "run_1"])
        .env("PINRAIL_JSON", "0")
        .env("PINRAIL_URL", &server.url)
        .env("TZ", "UTC")
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        "Amber Iron (ses_1)\n\
         codex · finished · forgeplane/pinrail\n\
         Stage: Fix the session cache, done\n\
         Last status: Committed 3f2a1c (2026-12-06 18:40)\n\
         \n\
         Waiting on the person:\n\
         - r_2 · pending · questions · Keep the old cache? · 2026-12-06 18:35\n\
         \n\
         Notes in this stage:\n\
         \n\
         2026-12-06 18:39\n\
         Changed `cache.rs`.\n\
         \n\
         Tests pass.\n"
    );
}

#[test]
fn session_show_says_how_the_agent_of_a_finished_or_waiting_session_exited() {
    let show = |attention: &str, end: &str| {
        let session = format!(
            r#""attention": "{attention}", "resume": {{"resume": true}}, "run_end": {end},
               "presence": {{"state": "stopped", "stop_reason": "exited"}}"#
        );
        let thread = THREAD.replace(r#""attention": "finished""#, &session);
        let server = MockServer::start(Box::new(move |_, _, _| (200, thread.clone())));
        let out = pinrail()
            .args(["session", "show", "codex/ses_1"])
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .output()
            .unwrap();
        let text = String::from_utf8(out.stdout).unwrap();
        text.lines().skip(1).take(2).collect::<Vec<_>>().join("\n")
    };
    let resume = "The agent is not running. To continue the session, run: pinrail resume ses_1";
    let exited = |code: &str, signal: &str| {
        format!(r#"{{"reason": "exited", "exit_code": {code}, "exit_signal": {signal}}}"#)
    };
    assert_eq!(
        show("finished", &exited("1", "null")),
        format!("codex · stopped (exited with code 1) · forgeplane/pinrail\n{resume}")
    );
    assert_eq!(
        show("needs_you", &exited("null", "\"KILL\"")),
        format!(
            "codex · needs you · stopped (ended by signal KILL) · forgeplane/pinrail\n{resume}"
        )
    );
    // a session Pinrail did not start has no run
    assert_eq!(
        show("finished", "null"),
        format!("codex · stopped (exited) · forgeplane/pinrail\n{resume}")
    );
}

#[test]
fn session_show_finds_a_session_by_its_id_or_its_agent_and_id() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", "/api/v1/sessions?q=ses_1&limit=5&include_archived=true") => (
            200,
            r#"{"total": 2, "sessions": [{"agent": "codex", "id": "ses_10"},
                                         {"agent": "codex", "id": "ses_1"}]}"#
                .into(),
        ),
        ("GET", "/api/v1/sessions?q=ses_9&limit=5&include_archived=true") => {
            (200, r#"{"total": 0, "sessions": []}"#.into())
        }
        ("GET", "/api/v1/sessions/codex/ses_1?parts=statuses%2Citems%2Cmessages") => {
            (200, THREAD.into())
        }
        other => panic!("unexpected {other:?}"),
    }));
    for target in ["ses_1", "codex/ses_1"] {
        let (code, _, stderr) = run(&server, &["session", "show", target, "--markdown"]);
        assert_eq!(code, 0, "{stderr}");
    }
    let (code, _, stderr) = run(&server, &["session", "show", "ses_9", "--markdown"]);
    assert_eq!(code, 1);
    assert!(stderr.contains("no session ses_9"), "{stderr}");
}

#[test]
fn session_wait_polls_until_the_session_is_in_a_state_then_shows_it() {
    let polls = Arc::new(Mutex::new(0));
    let seen = polls.clone();
    let server = MockServer::start(Box::new(move |method, path, _| {
        match (method, path) {
            ("GET", p) if p.starts_with("/api/v1/sessions/codex/ses_1/wait?") => {
                assert!(
                    p.contains("until=finished%2Cidle%2Cneeds_you%2Cstopped"),
                    "{p}"
                );
                let mut n = seen.lock().unwrap();
                *n += 1;
                // the first poll times out on the server's side
                if *n == 1 {
                    (204, String::new())
                } else {
                    (
                        200,
                        r#"{"id": "ses_1", "agent": "codex", "attention": "finished"}"#.into(),
                    )
                }
            }
            ("GET", "/api/v1/sessions/codex/ses_1?parts=statuses%2Citems%2Cmessages") => {
                (200, THREAD.into())
            }
            other => panic!("unexpected {other:?}"),
        }
    }));
    let (code, stdout, stderr) = run(&server, &["session", "wait", "codex/ses_1", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.starts_with("Amber Iron (ses_1)\ncodex · finished"),
        "{stdout}"
    );
    assert_eq!(*polls.lock().unwrap(), 2);
}

#[test]
fn session_wait_exits_4_when_the_timeout_runs_out() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", p)
            if p.starts_with("/api/v1/sessions/codex/ses_1/wait?")
                && p.contains("until=needs_you") =>
        {
            (204, String::new())
        }
        other => panic!("unexpected {other:?}"),
    }));
    let (code, _, stderr) = run(
        &server,
        &[
            "session",
            "wait",
            "codex/ses_1",
            "--until",
            "needs_you",
            "--timeout",
            "1",
        ],
    );
    assert_eq!(code, 4);
    assert!(
        stderr.contains("pinrail session wait codex/ses_1 --until needs_you --timeout 1"),
        "{stderr}"
    );
}

#[test]
fn session_wait_for_news_prints_each_session_s_news_and_says_they_were_told() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("GET", p) if p.starts_with("/api/v1/sessions/claude-code/me/news/wait?") => {
            assert!(!p.contains("sessions="), "{p}");
            (
                200,
                r#"{"sessions": [
                  {"handle": "api", "event": 12, "session": {"id": "ses_1", "agent": "codex",
                     "generated_name": "Amber Iron", "attention": "working", "repo": "acme/api"},
                   "news": [
                     {"kind": "stage", "stage": "Fix the login", "done": true, "text": "Committed 3f2a"},
                     {"kind": "stage", "stage": "Add tests", "done": false, "text": null},
                     {"kind": "note", "text": "Two files:\n\n- a.rs\n"},
                     {"kind": "waiting", "review": {"id": "r_1", "kind": "question", "title": "Which port?"}},
                     {"kind": "waiting", "wait": {"kind": "permission", "tool": "Bash", "summary": null}},
                     {"kind": "turn", "end": "done"}]},
                  {"handle": null, "event": 9, "session": {"id": "ses_2", "agent": "codex",
                     "generated_name": "Calm Neon", "attention": "finished",
                     "presence": {"state": "stopped"},
                     "run_end": {"reason": "exited", "exit_code": 1, "exit_signal": null}},
                   "news": [{"kind": "ended", "reason": "exited", "exit_code": 1, "exit_signal": null}]}
                ]}"#
                .into(),
            )
        }
        ("POST", "/api/v1/sessions/claude-code/me/news/told") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(
                body,
                serde_json::json!({"sessions": [{"id": "ses_1", "event": 12}, {"id": "ses_2", "event": 9}]})
            );
            (204, String::new())
        }
        other => panic!("unexpected {other:?}"),
    }));
    let out = pinrail()
        .args(["session", "wait", "--mine", "--news"])
        .env("PINRAIL_JSON", "0")
        .env("PINRAIL_URL", &server.url)
        .env("CLAUDECODE", "1")
        .env("CLAUDE_CODE_SESSION_ID", "me")
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        "api · Amber Iron (ses_1) · codex · working · acme/api\n\
         - Stage \"Fix the login\" done: Committed 3f2a\n\
         - Stage \"Add tests\" ended by the next stage\n\
         - Note: Two files:\n  \n  - a.rs\n\
         - Waits for the person: question r_1 \"Which port?\"\n\
         - Waits for the person in its terminal (Bash)\n\
         - The agent finished its turn\n\
         \n\
         Calm Neon (ses_2) · codex · stopped (exited with code 1)\n\
         - The agent has stopped (exited with code 1)\n"
    );
    assert_eq!(server.requests().len(), 2);
}

#[test]
fn session_outline_prints_a_stage_a_line() {
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("GET", "/api/v1/sessions/codex/ses_1?parts=outline") => (
            200,
            r#"{"session": {"id": "ses_1", "agent": "codex", "generated_name": "Amber Iron"},
                "outline": [
                  {"stage": 0, "name": null, "started_at": null, "ended_at": null, "state": "ended",
                   "last_status": null,
                   "counts": {"prompts": 1, "notes": 0, "questions": 0, "reviews": 0, "messages": 0, "comments": 0}},
                  {"stage": 1, "name": "Find the cause", "started_at": "2026-12-06T18:03:00Z",
                   "ended_at": "2026-12-06T18:15:00Z", "state": "ended",
                   "last_status": {"kind": "start", "text": "Find the cause"},
                   "counts": {"prompts": 1, "notes": 2, "questions": 0, "reviews": 0, "messages": 1, "comments": 0}},
                  {"stage": 2, "name": "Fix the cache", "started_at": "2026-12-06T18:15:00Z",
                   "ended_at": "2026-12-06T19:40:30Z", "state": "done",
                   "last_status": {"kind": "done", "text": "Committed 3f2a1c"},
                   "counts": {"prompts": 2, "notes": 0, "questions": 1, "reviews": 1, "messages": 0, "comments": 0}},
                  {"stage": 3, "name": "Run the suite", "started_at": "2026-12-06T19:41:00Z",
                   "ended_at": null, "state": "open",
                   "last_status": {"kind": "step", "text": "Running e2e"},
                   "counts": {"prompts": 0, "notes": 0, "questions": 0, "reviews": 0, "messages": 0, "comments": 0}}
                ]}"#
            .into(),
        ),
        other => panic!("unexpected {other:?}"),
    }
    }));
    let out = pinrail()
        .args(["session", "outline", "codex/ses_1"])
        .env("PINRAIL_JSON", "0")
        .env("PINRAIL_URL", &server.url)
        .env("TZ", "UTC")
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        "Amber Iron (ses_1)\n\
         \n\
         - 0 · Before the first stage · 1 prompt\n\
         - 1 · Find the cause · ended · 2026-12-06 18:03, 12 min · 1 prompt, 2 notes, 1 message\n\
         - 2 · Fix the cache · done · 2026-12-06 18:15, 1 h 25 min · Committed 3f2a1c · 2 prompts, 1 question, 1 review\n\
         - 3 · Run the suite · open · 2026-12-06 19:41 · Running e2e\n\
         \n\
         Read stages with: pinrail session show codex/ses_1 --stage 3\n"
    );
}

#[test]
fn session_show_stage_prints_the_entries_of_those_stages_in_order() {
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("GET", "/api/v1/sessions/codex/ses_1?stage=2") => (
            200,
            r#"{"session": {"id": "ses_1", "agent": "codex", "generated_name": "Amber Iron"},
                "statuses": [
                  {"kind": "start", "text": "Fix the cache", "at": "2026-12-06T18:15:01Z", "stage": 2},
                  {"kind": "note", "text": "Changed `cache.rs`.", "at": "2026-12-06T18:39:00Z", "stage": 2},
                  {"kind": "done", "text": "Committed 3f2a1c", "at": "2026-12-06T18:40:00Z", "stage": 2}
                ],
                "turns": [
                  {"turn": 2, "started_at": "2026-12-06T18:15:00Z", "prompt": "Fix it",
                   "replies": [{"at": "2026-12-06T18:41:00Z", "text": "Fixed and committed."}], "stage": 2}
                ],
                "messages": [
                  {"id": 1, "text": "Use v2.", "sent_by": "pnezis", "sent_at": "2026-12-06T18:42:00Z", "stage": 2,
                   "from": {"agent": "codex", "id": "ses_2", "name": "Coordinator", "relation": "parent"}},
                  {"id": 2, "text": "Go on.", "sent_by": "pnezis", "sent_at": "2026-12-06T18:43:00Z", "stage": 2, "from": null}
                ],
                "items": [
                  {"id": "r_2", "kind": "question", "status": "pending", "title": "Keep the old cache?",
                   "created_at": "2026-12-06T18:20:00Z", "stage": 2},
                  {"id": "r_1", "kind": "review", "plugin": "code-review", "status": "decided",
                   "title": "Fix the cache", "created_at": "2026-12-06T18:30:00Z", "stage": 2,
                   "decision": {"summary": {"verdict": {"label": "Approved"}}}}
                ],
                "comments": [
                  {"body": "Found the cause.", "created_at": "2026-12-06T18:16:00Z", "stage": 2,
                   "item": {"key": "PIN-42"}}
                ],
                "outline": null}"#
            .into(),
        ),
        other => panic!("unexpected {other:?}"),
    }
    }));
    let show = |args: &[&str]| {
        let out = pinrail()
            .args(args)
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("TZ", "UTC")
            .output()
            .unwrap();
        assert_eq!(
            out.status.code(),
            Some(0),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    assert_eq!(
        show(&["session", "show", "codex/ses_1", "--stage", "2"]),
        "Amber Iron (ses_1)\n\
         \n\
         2026-12-06 18:15 · Prompt\n\
         Fix it\n\
         \n\
         2026-12-06 18:15 · Started stage 2: Fix the cache\n\
         \n\
         2026-12-06 18:16 · Comment on PIN-42\n\
         Found the cause.\n\
         \n\
         2026-12-06 18:20 · Question r_2 · pending: Keep the old cache?\n\
         \n\
         2026-12-06 18:30 · Review r_1 · code-review · decided: Fix the cache · Approved\n\
         \n\
         2026-12-06 18:39 · Note\n\
         Changed `cache.rs`.\n\
         \n\
         2026-12-06 18:40 · Done: Committed 3f2a1c\n\
         \n\
         2026-12-06 18:41 · Reply\n\
         Fixed and committed.\n\
         \n\
         2026-12-06 18:42 · Message from the agent session Coordinator (ses_2), its parent\n\
         Use v2.\n\
         \n\
         2026-12-06 18:43 · Message from pnezis\n\
         Go on.\n"
    );
    assert_eq!(
        show(&[
            "session",
            "show",
            "codex/ses_1",
            "--stage",
            "2",
            "--only",
            "replies,notes"
        ]),
        "Amber Iron (ses_1)\n\
         \n\
         2026-12-06 18:39 · Note\n\
         Changed `cache.rs`.\n\
         \n\
         2026-12-06 18:41 · Reply\n\
         Fixed and committed.\n"
    );
}

#[test]
fn a_refused_payload_reads_as_markdown_and_points_at_the_plugins_shape() {
    let server = MockServer::start(Box::new(|_, _, _| {
        (422, r#"{"error":"invalid","message":"validation failed","violations":[{"path":"/payload/groups","message":"value is not of type array"}]}"#.into())
    }));
    let (code, stdout, stderr) = run(
        &server,
        &["submit", "list", "--title", "t", "--no-start", "--markdown"],
    );
    assert_eq!(code, 2);
    assert!(stdout.is_empty());
    assert_eq!(
        stderr,
        "pinrail: refused:\n  /payload/groups: value is not of type array\nThe payload it takes: pinrail plugins describe list\n"
    );
}

#[test]
fn a_plugin_that_is_not_installed_points_at_the_list_of_those_that_are() {
    // a guessed or misspelled name: the next step is to see what there is
    let server = MockServer::start(Box::new(|_, path, _| {
        match path {
        "/api/v1/reviews" => (422, r#"{"error":"invalid","message":"validation failed","violations":[{"path":"/plugin","message":"unknown plugin code_review"}]}"#.into()),
        "/api/v1/plugins/code_review/describe" => (404, r#"{"error":"not_found","message":"plugin code_review not found","violations":[]}"#.into()),
        "/api/v1/plugins" => (200, r#"{"plugins":[]}"#.into()),
        other => panic!("unexpected {other}"),
    }
    }));
    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "code_review",
            "--title",
            "t",
            "--no-start",
            "--markdown",
        ],
    );
    assert_eq!(code, 2);
    assert!(
        stderr.ends_with("Installed plugins: pinrail plugins\n"),
        "{stderr}"
    );

    let (code, _, stderr) = run(
        &server,
        &["plugins", "describe", "code_review", "--markdown"],
    );
    assert_eq!(code, 2);
    assert!(
        stderr.ends_with("Installed plugins: pinrail plugins\n"),
        "{stderr}"
    );
}

#[test]
fn waiting_flags_on_a_submit_that_does_not_wait_are_refused() {
    // without --wait the command returns at once: a decision file would
    // never be written, and an agent reading it later would find nothing
    let server = MockServer::start(Box::new(|_, _, _| (201, review("pending"))));
    for flag in [["--decision-out", "d.json"], ["--timeout", "60"]] {
        let (code, _, stderr) = run(
            &server,
            &[
                "submit",
                "list",
                "--title",
                "t",
                "--no-start",
                flag[0],
                flag[1],
            ],
        );
        assert_eq!(code, 1, "{} without --wait: {stderr}", flag[0]);
        assert!(stderr.contains("--wait"), "{stderr}");
    }
}

#[test]
fn wait_with_no_server_says_so_instead_of_calling_the_review_pending() {
    // nothing listens on this port: the app is closed, or the URL is wrong
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let out = pinrail()
        .args([
            "--url",
            &format!("http://127.0.0.1:{port}"),
            "wait",
            "r_1",
            "--timeout",
            "5",
        ])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(
        out.status.code(),
        Some(1),
        "not a timeout on a review: {stderr}"
    );
    assert!(stderr.contains("open the Pinrail app"), "{stderr}");
    assert!(!stderr.contains("still pending"), "{stderr}");
}

#[test]
fn a_command_with_no_server_says_to_open_the_app() {
    // the first discovery commands an agent runs, with the app closed: on
    // a port bound and let go, which a test running alongside can take in
    // between, so a port where something answered is tried again
    'port: for _ in 0..5 {
        let port = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let url = format!("http://127.0.0.1:{port}");
        for args in [&["plugins"][..], &["list"], &["show", "r_1"]] {
            let out = pinrail()
                .arg("--url")
                .arg(&url)
                .args(args)
                .output()
                .unwrap();
            let stderr = String::from_utf8_lossy(&out.stderr);
            if stderr.contains("the connection to the server") {
                continue 'port;
            }
            assert_eq!(out.status.code(), Some(1), "{args:?}: {stderr}");
            assert!(
                stderr.contains(&format!(
                    "not answering at {url} (from --url or PINRAIL_URL); open the Pinrail app"
                )),
                "{args:?}: {stderr}"
            );
        }
        return;
    }
    panic!("something answered on every port tried");
}

#[test]
fn ids_and_names_stay_one_path_segment() {
    // what is typed as an id or a name must not become a query or a route
    let paths = Arc::new(Mutex::new(Vec::new()));
    let seen = paths.clone();
    let server = MockServer::start(Box::new(move |_, path, _| {
        seen.lock().unwrap().push(path.to_string());
        (
            404,
            r#"{"error":"not_found","message":"not found","violations":[]}"#.into(),
        )
    }));
    run(&server, &["show", "r_1?format=markdown"]);
    run(&server, &["plugins", "remove", "a/b"]);
    let paths = paths.lock().unwrap();
    assert!(
        paths.contains(&"/api/v1/reviews/r_1%3Fformat%3Dmarkdown".to_string()),
        "{paths:?}"
    );
    assert!(
        paths.contains(&"/api/v1/plugins/a%2Fb".to_string()),
        "{paths:?}"
    );
}

#[test]
fn a_decision_that_cannot_be_rendered_still_exits_as_decided() {
    // the review ended and its decision arrived; only the markdown failed
    let server = MockServer::start(Box::new(|_, path, _| {
        if path.starts_with("/api/v1/reviews/r_1/wait") {
            (200, review("decided"))
        } else {
            (
                500,
                r#"{"error":"internal","message":"the template broke","violations":[]}"#.into(),
            )
        }
    }));
    let (code, stdout, stderr) = run(&server, &["wait", "r_1", "--markdown"]);
    assert_eq!(code, 0, "decided is decided: {stderr}");
    assert!(stdout.contains("decided"), "{stdout}");
    assert!(
        stdout.contains("\"action\": \"accept\""),
        "the decision itself: {stdout}"
    );
    assert!(stderr.contains("markdown"), "{stderr}");
}

/// Escape sequences, and a right-to-left override that reorders what follows it.
const HOSTILE: &str = "\u{1b}[2J\u{1b}]52;c;cm0gLXJm\u{7}\u{202e}";

fn assert_harmless(text: &str) {
    assert!(
        !text.contains('\u{1b}') && !text.contains('\u{7}'),
        "{text:?}"
    );
    assert!(!text.contains('\u{202e}'), "{text:?}");
}

#[test]
fn a_plugin_description_cannot_drive_the_terminal() {
    let listing = serde_json::json!({ "plugins": [{
        "name": "hello", "title": "Hello", "version": "1.0.0", "line": "1", "usable": true,
        "description": format!("Greets{HOSTILE} people"), "use_when": format!("always{HOSTILE}"),
    }]});
    let server = MockServer::start(Box::new(move |_, path, _| match path {
        "/api/v1/plugins" => (200, listing.to_string()),
        other => panic!("unexpected {other}"),
    }));
    let (code, stdout, stderr) = run(&server, &["plugins", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("Greets"), "{stdout}");
    assert_harmless(&stdout);
}

#[test]
fn a_refusal_cannot_drive_the_terminal() {
    let body = serde_json::json!({ "error": "invalid", "message": "validation failed",
        "violations": [{ "path": "/payload", "message": format!("bad{HOSTILE} value") }] });
    let server = MockServer::start(Box::new(move |_, _, _| (422, body.to_string())));
    let (code, _, stderr) = run(
        &server,
        &["submit", "list", "--title", "t", "--no-start", "--markdown"],
    );
    assert_eq!(code, 2, "{stderr}");
    assert!(stderr.contains("bad"), "{stderr}");
    assert_harmless(&stderr);
}

#[test]
fn a_discard_reason_cannot_drive_the_terminal() {
    let review = serde_json::json!({ "id": "r_1", "plugin": "list", "title": "t", "status": "discarded",
        "decision": null, "payload": {}, "discarded_by": "pat", "discarded_reason": format!("no{HOSTILE} thanks") });
    let server = MockServer::start(Box::new(move |_, _, _| (200, review.to_string())));
    let (code, _, stderr) = run(&server, &["wait", "r_1", "--json"]);
    assert_eq!(code, 5, "{stderr}");
    assert!(stderr.contains("discarded by pat"), "{stderr}");
    assert_harmless(&stderr);
}

#[test]
fn a_slow_answer_is_not_reported_as_an_app_that_is_not_running() {
    // the app is there and takes its time: past the CLI's limit, here
    // shortened to a second
    let server = MockServer::start(Box::new(|_, _, _| {
        std::thread::sleep(std::time::Duration::from_secs(2));
        (200, review("pending"))
    }));
    let out = pinrail()
        .args(["show", "r_1"])
        .current_dir(std::env::temp_dir())
        .env("PINRAIL_URL", &server.url)
        .env("PINRAIL_REQUEST_TIMEOUT", "1")
        .output()
        .unwrap();
    let (code, stderr) = (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    );
    assert_eq!(code, 1, "{stderr}");
    assert!(stderr.contains("did not finish answering"), "{stderr}");
    assert!(!stderr.contains("open the Pinrail app"), "{stderr}");
}

#[test]
fn a_wait_that_runs_out_gives_the_command_to_keep_waiting() {
    let server = MockServer::start(Box::new(|_, path, _| {
        assert!(path.starts_with("/api/v1/reviews/r_1/wait"), "{path}");
        (204, String::new())
    }));
    let (code, _, stderr) = run(&server, &["wait", "r_1", "--timeout", "1"]);
    assert_eq!(code, 4, "{stderr}");
    assert!(stderr.contains("pinrail wait r_1 --timeout 1"), "{stderr}");

    // the limit set once, in the environment
    let out = pinrail()
        .args(["--url", &server.url, "wait", "r_1"])
        .env("PINRAIL_TIMEOUT", "1")
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(4),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

#[test]
fn an_invalid_pinrail_timeout_is_refused_before_anything_is_sent() {
    let server = MockServer::start(Box::new(|_, path, _| panic!("nothing is sent: {path}")));
    for args in [
        vec!["wait", "r_1"],
        vec!["ask", "Why?"],
        vec!["submit", "list", "--title", "T", "--data", "{}", "--wait"],
    ] {
        let out = pinrail()
            .args(["--url", &server.url])
            .args(&args)
            .env("PINRAIL_TIMEOUT", "10m")
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert_eq!(out.status.code(), Some(1), "{args:?}: {stderr}");
        assert!(stderr.contains("PINRAIL_TIMEOUT"), "{stderr}");
    }
}

#[test]
fn json_can_be_given_inline_as_well_as_in_a_file() {
    let bodies = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = bodies.clone();
    let server = MockServer::start(Box::new(move |method, path, body| {
        if method == "POST" {
            seen.lock()
                .unwrap()
                .push(serde_json::from_str(body).unwrap());
        }
        match path {
            "/api/v1/reviews" => (201, review("pending")),
            "/api/v1/reviews/r_1/decision" => (200, review("decided")),
            other => panic!("unexpected {other}"),
        }
    }));
    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "list",
            "--title",
            "t",
            "--data",
            r#"{"groups": []}"#,
            "--no-start",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "--request",
            r#"{"plugin": "list", "title": "whole", "payload": {"groups": []}}"#,
            "--no-start",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    let (code, _, stderr) = run(
        &server,
        &["decide", "r_1", "--data", r#"{"decisions": []}"#],
    );
    assert_eq!(code, 0, "{stderr}");
    let bodies = bodies.lock().unwrap();
    assert_eq!(bodies[0]["payload"], serde_json::json!({ "groups": [] }));
    assert_eq!(bodies[1]["title"], "whole");
    assert_eq!(bodies[2]["data"], serde_json::json!({ "decisions": [] }));

    // JSON that does not parse says so, rather than naming a missing file
    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "list",
            "--title",
            "t",
            "--data",
            "{groups: []}",
            "--no-start",
        ],
    );
    assert_eq!(code, 1);
    assert!(stderr.contains("not valid JSON"), "{stderr}");
    assert!(!stderr.contains("No such file"), "{stderr}");
}

#[test]
fn every_command_help_names_the_global_options() {
    for command in [
        &["list"][..],
        &["show"],
        &["wait"],
        &["submit"],
        &["plugins"],
        &["plugins", "describe"],
    ] {
        let out = pinrail().args(command).arg("--help").output().unwrap();
        let help = String::from_utf8_lossy(&out.stdout);
        for option in ["--json", "--url"] {
            assert!(
                help.contains(option),
                "{command:?} --help leaves out {option}:\n{help}"
            );
        }
    }
}

#[test]
fn with_json_an_error_on_stderr_is_one_line_of_json() {
    let server = MockServer::start(Box::new(|_, _, _| {
        (422, r#"{"error":"invalid","message":"validation failed","violations":[{"path":"/title","message":"is required"}]}"#.into())
    }));
    let (code, _, stderr) = run(&server, &["submit", "list", "--title", "", "--no-start"]);
    assert_eq!(code, 2);
    let error: serde_json::Value = serde_json::from_str(stderr.trim()).expect(&stderr);
    assert_eq!(error["error"], "invalid");
    assert_eq!(error["violations"][0]["path"], "/title");
    assert_eq!(error["exit"], 2);

    // an error of the CLI's own, with nothing listening
    let out = pinrail()
        .args(["--url", "http://127.0.0.1:1", "show", "r_1"])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(1));
    let error: serde_json::Value = serde_json::from_str(stderr.trim()).expect(&stderr);
    assert_eq!(error["error"], "cli");
    assert_eq!(error["exit"], 1);
    assert!(
        error["message"].as_str().unwrap().contains("not answering"),
        "{error}"
    );
}

#[test]
fn text_from_a_review_cannot_drive_the_terminal() {
    // a title with escape sequences: clear the screen, set the clipboard
    let server = MockServer::start(Box::new(|_, path, _| {
        if path.starts_with("/api/v1/reviews/r_1/wait") {
            (200, review("decided"))
        } else {
            (
                200,
                "r_1 · decided · Ship\u{1b}[2J it\u{1b}]52;c;cm0gLXJm\u{7}\nlist\n\n\t- a tab stays\n"
                    .into(),
            )
        }
    }));
    let (code, stdout, stderr) = run(&server, &["wait", "r_1", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        !stdout.contains('\u{1b}') && !stdout.contains('\u{7}'),
        "{stdout:?}"
    );
    assert!(
        stdout.contains("Ship it\nlist\n\n\t- a tab stays"),
        "{stdout:?}"
    );
}

/// A server error is not a refusal: there is nothing for the agent to fix
/// and resubmit, so it exits 1, and a wait keeps waiting through one.
#[test]
fn a_server_error_is_not_a_refusal_and_a_wait_rides_it_out() {
    let server = MockServer::start(Box::new(|_, _, _| {
        (
            500,
            r#"{"error":"internal","message":"database: disk I/O error","violations":[]}"#.into(),
        )
    }));
    let (code, _, stderr) = run(&server, &["show", "r_1"]);
    assert_eq!(code, 1, "{stderr}");
    assert!(stderr.contains("disk I/O error"), "{stderr}");

    let polls = Arc::new(Mutex::new(0));
    let seen = polls.clone();
    let server = MockServer::start(Box::new(move |_, path, _| {
        if !path.starts_with("/api/v1/reviews/r_1/wait") {
            return (
                404,
                r#"{"error":"not_found","message":"no","violations":[]}"#.into(),
            );
        }
        let mut n = seen.lock().unwrap();
        *n += 1;
        if *n == 1 {
            (
                500,
                r#"{"error":"internal","message":"database is locked","violations":[]}"#.into(),
            )
        } else {
            (200, review("decided"))
        }
    }));
    let (code, stdout, stderr) = run(&server, &["wait", "r_1"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("\"decided\""), "{stdout}");
    assert!(stderr.contains("database is locked"), "{stderr}");
    assert!(*polls.lock().unwrap() >= 2);
}

#[test]
fn an_install_the_app_fails_exits_1_and_a_refused_one_2() {
    for (status, kind, exit) in [(500, "internal", 1), (422, "invalid", 2)] {
        let failed = format!(
            r#"{{"error":"{kind}","message":"the plugin cannot be installed","violations":[]}}"#
        );
        let server = MockServer::start(Box::new(move |_, path, _| match path {
            "/api/v1/plugins/install" => (status, failed.clone()),
            other => panic!("unexpected {other}"),
        }));
        let (code, _, stderr) = run(&server, &["plugins", "install", "./triage"]);
        assert_eq!(code, exit, "{kind}: {stderr}");
    }
}

#[test]
fn a_status_the_cli_does_not_know_is_an_error_not_an_ending() {
    // a newer server, or a body that is not a review: exit 3 would tell the
    // agent that nobody decided
    let server = MockServer::start(Box::new(|_, _, _| {
        (200, r#"{"id":"r_1","plugin":"list","title":"t","status":"archived","decision":null,"payload":{}}"#.into())
    }));
    let (code, _, stderr) = run(&server, &["wait", "r_1"]);
    assert_eq!(code, 1, "{stderr}");
    assert!(stderr.contains("archived"), "{stderr}");
}

#[test]
fn list_searches_with_search() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", p) if p.starts_with("/api/v1/reviews?") && p.contains("q=dedup") => (
            200,
            r#"{"reviews":[],"total":0,"has_more":false,"next_cursor":null}"#.into(),
        ),
        other => panic!("unexpected {other:?}"),
    }));
    let (code, _, stderr) = run(&server, &["list", "--search", "dedup"]);
    assert_eq!(code, 0, "{stderr}");
    let (_, help, _) = run(&server, &["list", "--help"]);
    assert!(help.contains("--search <WORDS>"), "{help}");
}

#[test]
fn list_all_follows_the_cursor_to_the_last_page() {
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("GET", "/api/v1/reviews?status=decided") => (
            200,
            r#"{"reviews":[{"id":"r_4"},{"id":"r_3"}],"total":5,"has_more":true,"next_cursor":"r_3"}"#.into(),
        ),
        ("GET", "/api/v1/reviews?status=decided&cursor=r_3") => (
            200,
            r#"{"reviews":[{"id":"r_2"},{"id":"r_1"}],"total":5,"has_more":true,"next_cursor":"r_1"}"#.into(),
        ),
        ("GET", "/api/v1/reviews?status=decided&cursor=r_1") => (
            200,
            r#"{"reviews":[{"id":"r_0"}],"total":5,"has_more":false,"next_cursor":null}"#.into(),
        ),
        other => panic!("unexpected {other:?}"),
    }
    }));
    let (code, stdout, stderr) = run(&server, &["list", "--status", "decided", "--all"]);
    assert_eq!(code, 0, "{stderr}");
    let ids: Vec<String> = serde_json::from_str::<serde_json::Value>(&stdout)
        .unwrap()
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap().to_string())
        .collect();
    assert_eq!(ids, vec!["r_4", "r_3", "r_2", "r_1", "r_0"]);
    assert_eq!(server.requests().len(), 3);

    // without --all, one page, as a plain array
    let (code, stdout, _) = run(&server, &["list", "--status", "decided"]);
    assert_eq!(code, 0);
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&stdout)
            .unwrap()
            .as_array()
            .map(Vec::len),
        Some(2)
    );
}

#[test]
fn list_show_withdraw_decide_and_plugins_hit_the_right_endpoints() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("GET", "/api/v1/reviews?status=pending&repo=acme") => (
            200,
            r#"{"reviews":[],"total":0,"has_more":false,"next_cursor":null}"#.into(),
        ),
        ("GET", "/api/v1/reviews?status=pending&include_revised=true") => (
            200,
            r#"{"reviews":[],"total":0,"has_more":false,"next_cursor":null}"#.into(),
        ),
        ("GET", "/api/v1/reviews/r_1") => (200, review("pending")),
        ("GET", "/api/v1/reviews/r_1/rounds") => (200, "[]".into()),
        ("POST", "/api/v1/reviews/r_1/withdraw") => {
            let sent: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(sent, serde_json::json!({"reason":"moved on"}));
            (200, review("withdrawn"))
        }
        ("POST", "/api/v1/reviews/r_1/decision") => {
            let sent: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(
                sent,
                serde_json::json!({"data":{"ok":true},"agent_note":"fine"})
            );
            (200, review("decided"))
        }
        ("GET", "/api/v1/plugins") => (200, r#"{"plugins":[]}"#.into()),
        other => panic!("unexpected {other:?}"),
    }));
    let dir = tempdir();
    std::fs::write(dir.join("d.json"), r#"{"ok":true}"#).unwrap();

    assert_eq!(
        run(&server, &["list", "--status", "pending", "--repo", "acme"]).0,
        0
    );
    assert_eq!(run(&server, &["list", "--include-revised"]).0, 0);
    let (code, stdout, _) = run(&server, &["show", "r_1", "--pretty"]);
    assert_eq!(code, 0);
    assert!(stdout.contains("\n  \"id\": \"r_1\""));
    assert_eq!(run(&server, &["rounds", "r_1"]).0, 0);
    assert_eq!(
        run(&server, &["withdraw", "r_1", "--reason", "moved on"]).0,
        0
    );
    assert_eq!(
        run(
            &server,
            &[
                "decide",
                "r_1",
                "--data",
                dir.join("d.json").to_str().unwrap(),
                "--note",
                "fine"
            ]
        )
        .0,
        0
    );
    assert_eq!(run(&server, &["plugins"]).0, 0);
}

#[test]
fn unreachable_server_exits_1_without_auto_start_config() {
    let out = pinrail()
        .args(["show", "r_1"])
        .env("PINRAIL_URL", "http://127.0.0.1:9")
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    assert!(
        String::from_utf8_lossy(&out.stderr)
            .contains("the server is not answering at http://127.0.0.1:9 (from --url or PINRAIL_URL); open the Pinrail app")
    );

    let dir = tempdir();
    let out = pinrail()
        .args(["submit", "list", "--title", "t"])
        .env("PINRAIL_URL", "http://127.0.0.1:9")
        .env("PINRAIL_DATA_DIR", &dir)
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(1));
    // an explicit --url/PINRAIL_URL is never auto-started; discovery would be
    assert!(String::from_utf8_lossy(&out.stderr).contains("not answering at http://127.0.0.1:9"));
}

#[test]
fn discovers_the_server_from_server_json_in_the_data_dir() {
    let server = MockServer::start(Box::new(|_, _, _| (200, review("pending"))));
    let dir = tempdir();
    std::fs::write(
        dir.join("server.json"),
        format!(r#"{{"url":"{}","port":1}}"#, server.url),
    )
    .unwrap();
    let out = pinrail()
        .args(["show", "r_1"])
        .env("PINRAIL_DATA_DIR", &dir)
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// A server command for the system's shell: `sh` on Unix, `cmd` on Windows.
fn for_shell(unix: &str, windows: &str) -> String {
    if cfg!(windows) { windows } else { unix }.to_string()
}

#[test]
fn create_auto_starts_the_server_with_the_configured_command() {
    // the "server" is a shell one-liner that writes server.json pointing at a mock
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", "/api/v1/info") => (200, "{}".into()),
        ("POST", "/api/v1/reviews") => (201, review("pending")),
        other => panic!("unexpected {other:?}"),
    }));
    let dir = tempdir();
    // a stale server.json from a previous run points at a dead port, so
    // discovery never depends on whatever happens to listen on 4747
    std::fs::write(dir.join("server.json"), r#"{"url":"http://127.0.0.1:9"}"#).unwrap();
    let cmd = for_shell(
        &format!(
            "sleep 0.3; printf '{{\"url\":\"{}\"}}' > \"$PINRAIL_DATA_DIR/server.json\"; sleep 5",
            server.url
        ),
        &format!(
            "ping -n 2 127.0.0.1 >NUL & echo {{\"url\":\"{}\"}}> \"%PINRAIL_DATA_DIR%\\server.json\" & ping -n 6 127.0.0.1 >NUL",
            server.url
        ),
    );
    let out = pinrail()
        .args(["submit", "list", "--title", "t", "--verbose"])
        .env("PINRAIL_DATA_DIR", &dir)
        .env("PINRAIL_SERVER_CMD", &cmd)
        .env("PINRAIL_PORT", "9")
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "{stderr}");
    assert!(stderr.contains("starting it"), "{stderr}");
    assert!(dir.join("server.log").exists());
}

/// A server that another start brought up counts, even when it is not
/// the one this start ran: two agents starting the app at once end up
/// with one server, and both use it.
#[test]
fn a_start_uses_any_server_that_comes_up_at_the_address() {
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    // the other start's server, up a moment after this one began waiting
    let other = thread::spawn(move || {
        thread::sleep(std::time::Duration::from_millis(700));
        MockServer::start_on(
            TcpListener::bind(("127.0.0.1", port)).unwrap(),
            Box::new(|method, path, _| match (method, path) {
                ("GET", "/api/v1/info") => (200, "{}".into()),
                ("GET", "/api/v1/plugins") => (200, r#"{"plugins":[]}"#.into()),
                other => panic!("unexpected {other:?}"),
            }),
        )
    });
    let dir = tempdir();
    let started = std::time::Instant::now();
    let out = pinrail()
        .args(["plugins"])
        .env("PINRAIL_DATA_DIR", &dir)
        // this start's own server never comes up
        .env(
            "PINRAIL_SERVER_CMD",
            for_shell("sleep 30", "ping -n 31 127.0.0.1 >NUL"),
        )
        .env("PINRAIL_PORT", port.to_string())
        .output()
        .unwrap();
    let _server = other.join().unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(started.elapsed() < std::time::Duration::from_secs(20));
}

/// A start command that fails is said at once, with its log, and the log
/// another server was writing is kept.
#[test]
fn a_start_command_that_exits_fails_at_once_and_keeps_the_log() {
    let dir = tempdir();
    std::fs::write(dir.join("server.log"), "an earlier server's log\n").unwrap();
    std::fs::write(dir.join("server.json"), r#"{"url":"http://127.0.0.1:9"}"#).unwrap();
    let started = std::time::Instant::now();
    let out = pinrail()
        .args(["plugins"])
        .env("PINRAIL_DATA_DIR", &dir)
        .env(
            "PINRAIL_SERVER_CMD",
            for_shell(
                "echo no such app >&2; exit 127",
                "echo no such app 1>&2 & exit 127",
            ),
        )
        .env("PINRAIL_PORT", "9")
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(1), "{stderr}");
    assert!(
        started.elapsed() < std::time::Duration::from_secs(10),
        "{stderr}"
    );
    assert!(stderr.contains("server.log"), "{stderr}");
    let log = std::fs::read_to_string(dir.join("server.log")).unwrap();
    assert!(log.starts_with("an earlier server's log\n"), "{log}");
    assert!(log.contains("no such app"), "{log}");
    assert!(dir.join("server.json").exists());
}

#[test]
fn listing_the_plugins_starts_the_server_too() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", "/api/v1/info") => (200, "{}".into()),
        ("GET", "/api/v1/plugins") => (200, r#"{"plugins":[]}"#.into()),
        other => panic!("unexpected {other:?}"),
    }));
    let dir = tempdir();
    std::fs::write(dir.join("server.json"), r#"{"url":"http://127.0.0.1:9"}"#).unwrap();
    let cmd = for_shell(
        &format!(
            "sleep 0.3; printf '{{\"url\":\"{}\"}}' > \"$PINRAIL_DATA_DIR/server.json\"; sleep 5",
            server.url
        ),
        &format!(
            "ping -n 2 127.0.0.1 >NUL & echo {{\"url\":\"{}\"}}> \"%PINRAIL_DATA_DIR%\\server.json\" & ping -n 6 127.0.0.1 >NUL",
            server.url
        ),
    );
    let out = pinrail()
        .args(["plugins", "--verbose"])
        .env("PINRAIL_DATA_DIR", &dir)
        .env("PINRAIL_SERVER_CMD", &cmd)
        .env("PINRAIL_PORT", "9")
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "{stderr}");
    assert!(stderr.contains("starting it"), "{stderr}");
}

#[test]
fn a_server_that_does_not_answer_is_named_with_where_its_address_came_from() {
    let message = |args: &[&str], envs: &[(&str, &str)]| {
        let dir = tempdir();
        let mut cmd = pinrail();
        cmd.args(args).env("PINRAIL_DATA_DIR", &dir);
        for (k, v) in envs {
            cmd.env(k, v);
        }
        let out = cmd.output().unwrap();
        assert_eq!(out.status.code(), Some(1));
        let error: serde_json::Value = serde_json::from_slice(&out.stderr).unwrap();
        error["message"].as_str().unwrap().to_string()
    };
    let given = message(&["show", "r_1"], &[("PINRAIL_URL", "http://127.0.0.1:9")]);
    assert!(
        given.contains("http://127.0.0.1:9 (from --url or PINRAIL_URL)"),
        "{given}"
    );
    // the default address, and a command that would have started it: the
    // same words, whichever path found the server missing
    let default = message(
        &["submit", "list", "--title", "t"],
        &[("PINRAIL_PORT", "9")],
    );
    assert!(
        default.contains("http://127.0.0.1:9 (the default)"),
        "{default}"
    );
    assert!(default.contains("PINRAIL_SERVER_CMD"), "{default}");
    let listed = message(&["show", "r_1"], &[("PINRAIL_PORT", "9")]);
    assert_eq!(
        listed.split(':').next(),
        default.split(':').next(),
        "{listed} / {default}"
    );
}

/// A folder of the test's own, removed when the test ends.
struct TempDir(std::path::PathBuf);

impl std::ops::Deref for TempDir {
    type Target = std::path::PathBuf;
    fn deref(&self) -> &std::path::PathBuf {
        &self.0
    }
}

impl AsRef<std::path::Path> for TempDir {
    fn as_ref(&self) -> &std::path::Path {
        &self.0
    }
}

impl AsRef<std::ffi::OsStr> for TempDir {
    fn as_ref(&self) -> &std::ffi::OsStr {
        self.0.as_os_str()
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn tempdir() -> TempDir {
    let dir = std::env::temp_dir().join(format!(
        "pinrail-cli-test-{}-{}",
        std::process::id(),
        rand_suffix()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    TempDir(dir)
}

/// The full path of `path` as the CLI writes it: resolved, and without the
/// `\\?\` that Windows puts before a resolved drive path.
fn full_path(path: &std::path::Path) -> std::path::PathBuf {
    let resolved = path.canonicalize().unwrap();
    let plain = resolved
        .to_string_lossy()
        .strip_prefix(r"\\?\")
        .map(std::path::PathBuf::from);
    plain.unwrap_or(resolved)
}

fn rand_suffix() -> u128 {
    use std::time::{SystemTime, UNIX_EPOCH};
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos()
}

#[test]
fn describe_gives_one_plugin_whole_and_says_when_one_is_broken() {
    let server = MockServer::start(Box::new(|method, path, _| {
        assert_eq!(method, "GET");
        let body = r#"{"plugins":[{"name":"list","title":"List","version":"1.2.0","description":"Items to accept or reject.","use_when":"Before posting review comments","payload_schema":{"type":"object"},"decision_schema":{"type":"object"},"example":{"groups":[]},"markdown":true}]}"#;
        match path {
            "/api/v1/plugins/list/describe" => (200, body.into()),
            "/api/v1/plugins" => (200, r#"{"plugins":[{"name":"hello","path":"/src/hello","error":"entry view/index.html not found"}]}"#.into()),
            _ => (
                404,
                r#"{"error":"not_found","message":"plugin nope not found","violations":[]}"#.into(),
            ),
        }
    }));
    // JSON is the app's description, as it gives it
    let (code, stdout, stderr) = run(&server, &["plugins", "describe", "list"]);
    assert_eq!(code, 0, "{stderr}");
    let doc: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(doc["name"], "list", "the plugin itself, not a list of one");
    assert_eq!(doc["use_when"], "Before posting review comments");
    assert!(doc.get("submit").is_none(), "{doc}");

    // one plugin is the document: its heading first, its command, no general parts
    let (code, stdout, _) = run(&server, &["plugins", "describe", "list", "--markdown"]);
    assert_eq!(code, 0);
    assert!(stdout.starts_with("# List (`list`) · 1.2.0\n"), "{stdout}");
    assert!(stdout.contains("**Use when:** Before posting review comments"));
    assert!(stdout.contains("pinrail submit list --title"));
    assert!(!stdout.contains("| 4 | timed out") && !stdout.contains("# Pinrail plugins"));
    // the decision's schema only when asked for; it reads as markdown otherwise
    assert!(
        stdout.contains("pinrail plugins describe list --decision-schema"),
        "{stdout}"
    );
    assert!(!stdout.contains("is shaped by"));
    // --decision-schema: the schema alone, JSON either way
    let (_, stdout, _) = run(
        &server,
        &[
            "plugins",
            "describe",
            "list",
            "--decision-schema",
            "--markdown",
        ],
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&stdout).unwrap(),
        serde_json::json!({"type":"object"})
    );
    let (_, stdout, _) = run(
        &server,
        &[
            "plugins",
            "describe",
            "list",
            "--payload-schema",
            "--markdown",
        ],
    );
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&stdout).unwrap(),
        serde_json::json!({"type":"object"})
    );
    let (_, stdout, _) = run(&server, &["plugins", "describe", "list", "--example"]);
    assert_eq!(
        serde_json::from_str::<serde_json::Value>(&stdout).unwrap(),
        serde_json::json!({"groups":[]})
    );
    let (code, _, _) = run(
        &server,
        &[
            "plugins",
            "describe",
            "list",
            "--example",
            "--payload-schema",
        ],
    );
    assert_eq!(code, 1, "one part at a time");

    // a plugin's name
    let (code, _, stderr) = run(&server, &["plugins", "describe"]);
    assert_eq!(code, 1, "bad arguments, not refused");
    assert!(stderr.contains("<NAME>"), "{stderr}");

    let (code, _, stderr) = run(&server, &["plugins", "describe", "nope", "--markdown"]);
    assert_eq!(code, 2);
    assert_eq!(
        stderr,
        "pinrail: refused: plugin nope not found\nInstalled plugins: pinrail plugins\n"
    );

    // installed but broken: said so, with where to look
    let (code, _, stderr) = run(&server, &["plugins", "describe", "hello", "--markdown"]);
    assert_eq!(code, 2);
    assert_eq!(
        stderr,
        "pinrail: refused: plugin hello is installed but can't be used: entry view/index.html not found\n\
         What to fix: pinrail plugins check /src/hello\n"
    );
}

#[test]
fn a_dry_run_checks_the_submission_and_creates_nothing() {
    let server = MockServer::start(Box::new(|method, path, body| {
        assert_eq!((method, path), ("POST", "/api/v1/reviews/validate"));
        let sent: serde_json::Value = serde_json::from_str(body).unwrap();
        if sent["title"] == "" {
            return (422, r#"{"error":"invalid","message":"validation failed","violations":[{"path":"/title","message":"is required"}]}"#.into());
        }
        (
            200,
            r#"{"valid":true,"name":"list","plugin_version":"1.2.0"}"#.into(),
        )
    }));
    let (code, stdout, stderr) = run(
        &server,
        &["submit", "list", "--title", "t", "--dry-run", "--no-start"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains(r#""valid":true"#), "{stdout}");
    assert!(stderr.is_empty(), "{stderr}");

    let (code, _, stderr) = run(
        &server,
        &["submit", "list", "--title", "", "--dry-run", "--no-start"],
    );
    assert_eq!(code, 2);
    assert!(stderr.contains(r#""path":"/title""#), "{stderr}");

    let (code, _, _) = run(
        &server,
        &["submit", "list", "--title", "t", "--dry-run", "--wait"],
    );
    assert_eq!(code, 1, "--dry-run with --wait is bad arguments");
}

#[test]
fn a_request_file_is_the_body_and_flags_override_its_keys() {
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        seen.lock()
            .unwrap()
            .push(serde_json::from_str(body).unwrap());
        (201, review("pending"))
    }));
    let dir = tempdir();
    let request = dir.join("request.json");
    std::fs::write(
        &request,
        r#"{"plugin":"list","title":"Sentry triage","origin":{"repo":"acme"},"requested_by":"agent","payload":{"groups":[]}}"#,
    )
    .unwrap();
    std::fs::write(
        dir.join("p.json"),
        r#"{"groups":[{"title":"x","items":[]}]}"#,
    )
    .unwrap();

    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "--request",
            request.to_str().unwrap(),
            "--no-start",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "--request",
            request.to_str().unwrap(),
            "--title",
            "Sentry triage, round 2",
            "--revises",
            "r_1",
            "--data",
            dir.join("p.json").to_str().unwrap(),
            "--no-start",
        ],
    );
    assert_eq!(code, 0, "{stderr}");

    let sent = sent.lock().unwrap();
    assert_eq!(sent[0]["plugin"], "list");
    assert_eq!(sent[0]["title"], "Sentry triage");
    assert_eq!(sent[0]["origin"]["repo"], "acme");
    assert_eq!(
        sent[0]["requested_by"], "agent",
        "the file's, not the default"
    );
    assert_eq!(sent[1]["title"], "Sentry triage, round 2");
    assert_eq!(sent[1]["revises"], "r_1");
    assert_eq!(sent[1]["payload"]["groups"][0]["title"], "x");
    assert_eq!(
        sent[1]["origin"]["repo"], "acme",
        "the rest of the file stays"
    );

    std::fs::write(&request, "[]").unwrap();
    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "--request",
            request.to_str().unwrap(),
            "--no-start",
        ],
    );
    assert_eq!(code, 1);
    assert!(stderr.contains("must hold a JSON object"), "{stderr}");
    let (code, _, _) = run(&server, &["submit", "list", "--no-start"]);
    assert_eq!(code, 1, "--title is wanted without --request");
}

#[test]
fn a_refusal_in_plain_text_is_reported_as_a_refusal() {
    // what something in front of the server, or an older server, sends
    let server = MockServer::start(Box::new(|_, _, _| {
        (
            413,
            "Failed to buffer the request body: length limit exceeded".into(),
        )
    }));
    let dir = tempdir();
    std::fs::write(dir.join("p.json"), r#"{"groups":[]}"#).unwrap();
    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "list",
            "--title",
            "t",
            "--data",
            dir.join("p.json").to_str().unwrap(),
            "--no-start",
        ],
    );
    assert_eq!(code, 2, "{stderr}");
    assert!(stderr.contains("length limit exceeded"), "{stderr}");
    assert!(!stderr.contains("invalid JSON"), "{stderr}");
}

fn sha256(text: &str) -> String {
    use sha2::Digest;
    format!("{:x}", sha2::Sha256::digest(text.as_bytes()))
}

#[test]
fn submit_checks_then_uploads_only_what_the_app_lacks() {
    let pivot = sha256("pivot glb");
    let column = sha256("column glb");
    let sent = Arc::new(Mutex::new(Vec::<(String, String, String)>::new()));
    let seen = sent.clone();
    let (have, missing) = (column.clone(), pivot.clone());
    let server = MockServer::start(Box::new(move |method, path, body| {
        seen.lock()
            .unwrap()
            .push((method.into(), path.into(), body.into()));
        match (method, path) {
            ("POST", "/api/v1/reviews/validate") => (
                200,
                r#"{"valid":true,"name":"model","plugin_version":"2.0.0"}"#.into(),
            ),
            ("HEAD", p) if p.ends_with(&have) => (200, String::new()),
            ("HEAD", p) if p.ends_with(&missing) => (404, String::new()),
            ("PUT", p) if p.ends_with(&missing) => {
                (201, format!(r#"{{"sha256":"{missing}","size":9}}"#))
            }
            ("POST", "/api/v1/reviews") => (201, review("pending")),
            other => panic!("unexpected {other:?}"),
        }
    }));
    let dir = tempdir();
    std::fs::write(
        dir.join("p.json"),
        r#"{"models":[{"id":"L1","name":"Pivot","file":{"$attachment":"pivot.glb"}}]}"#,
    )
    .unwrap();
    std::fs::write(dir.join("pivot.glb"), "pivot glb").unwrap();
    std::fs::write(dir.join("v2.glb"), "column glb").unwrap();
    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "model",
            "--title",
            "t",
            "--no-start",
            "--data",
            dir.join("p.json").to_str().unwrap(),
            "--attach",
            dir.join("pivot.glb").to_str().unwrap(),
            "--attach",
            &format!("{}=column.glb", dir.join("v2.glb").display()),
            "--verbose",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert!(stderr.contains("uploading pivot.glb (9 bytes)"), "{stderr}");
    assert!(!stderr.contains("uploading column.glb"), "{stderr}");

    let sent = sent.lock().unwrap();
    let order: Vec<String> = sent
        .iter()
        .map(|(m, p, _)| {
            format!(
                "{m} {}",
                p.replace(&pivot, "{pivot}").replace(&column, "{column}")
            )
        })
        .collect();
    assert_eq!(
        order,
        [
            "POST /api/v1/reviews/validate",
            "HEAD /api/v1/attachments/{column}",
            "HEAD /api/v1/attachments/{pivot}",
            "PUT /api/v1/attachments/{pivot}",
            "POST /api/v1/reviews",
        ]
    );
    assert_eq!(sent[3].2, "pivot glb", "the file's bytes, as they are");
    let submitted: serde_json::Value = serde_json::from_str(&sent[4].2).unwrap();
    assert_eq!(
        submitted["attachments"],
        serde_json::json!({
            "column.glb": { "sha256": column, "size": 10, "media_type": "model/gltf-binary" },
            "pivot.glb": { "sha256": pivot, "size": 9, "media_type": "model/gltf-binary" },
        })
    );
}

#[test]
fn a_dry_run_or_a_refused_submission_uploads_nothing() {
    let refuse = Arc::new(Mutex::new(false));
    let refusing = refuse.clone();
    let server = MockServer::start(Box::new(move |method, path, _| {
        match (method, path) {
        ("POST", "/api/v1/reviews/validate") if *refusing.lock().unwrap() => (
            422,
            r#"{"error":"invalid","message":"validation failed","violations":[{"path":"/attachments/a.glb","message":"this plugin takes .png, not model/gltf-binary"}]}"#.into(),
        ),
        ("POST", "/api/v1/reviews/validate") => (200, r#"{"valid":true,"name":"model","plugin_version":"2.0.0"}"#.into()),
        other => panic!("unexpected {other:?}"),
    }
    }));
    let dir = tempdir();
    std::fs::write(dir.join("a.glb"), "a").unwrap();
    // the request file names its files relative to itself
    std::fs::write(
        dir.join("request.json"),
        r#"{"plugin":"model","title":"t","payload":{},"attachments":{"a.glb":"a.glb"}}"#,
    )
    .unwrap();
    let request = dir.join("request.json");
    let args = [
        "submit",
        "--request",
        request.to_str().unwrap(),
        "--no-start",
    ];

    let (code, _, stderr) = run(&server, &[&args[..], &["--dry-run"]].concat());
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(server.requests(), ["POST /api/v1/reviews/validate"]);

    *refuse.lock().unwrap() = true;
    let (code, _, stderr) = run(&server, &args);
    assert_eq!(code, 2);
    assert!(stderr.contains("this plugin takes .png"), "{stderr}");
    assert_eq!(
        server.requests().len(),
        2,
        "no HEAD, no PUT: {:?}",
        server.requests()
    );
}

#[test]
fn a_missing_file_or_two_flags_with_one_name_stop_before_anything_is_sent() {
    let server = MockServer::start(Box::new(|method, path, _| {
        panic!("unexpected {method} {path}")
    }));
    let dir = tempdir();
    std::fs::write(dir.join("a.glb"), "a").unwrap();
    let a = dir.join("a.glb");
    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "model",
            "--title",
            "t",
            "--no-start",
            "--attach",
            "nowhere/x.glb",
        ],
    );
    assert_eq!(code, 1);
    assert!(stderr.contains("reading nowhere/x.glb"), "{stderr}");
    let (code, _, stderr) = run(
        &server,
        &[
            "submit",
            "model",
            "--title",
            "t",
            "--no-start",
            "--attach",
            a.to_str().unwrap(),
            "--attach",
            a.to_str().unwrap(),
        ],
    );
    assert_eq!(code, 1);
    assert!(stderr.contains("two --attach flags name a.glb"), "{stderr}");
    assert!(server.requests().is_empty());
}

#[test]
fn attachments_lists_a_review_s_files_and_saves_one() {
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("GET", "/api/v1/reviews/r_1") => (200, r#"{"id":"r_1","attachments":[{"name":"Pivot lamp.glb","size":9,"media_type":"model/gltf-binary","sha256":"ab"}]}"#.into()),
        ("GET", "/api/v1/reviews/r_1/attachments/Pivot%20lamp.glb") => (200, "pivot glb".into()),
        ("GET", "/api/v1/reviews/r_1/attachments/nope.glb") => (404, r#"{"error":"not_found","message":"review r_1 carries no attachment \"nope.glb\"","violations":[]}"#.into()),
        other => panic!("unexpected {other:?}"),
    }
    }));
    let (code, stdout, _) = run(&server, &["attachments", "list", "r_1"]);
    assert_eq!(code, 0);
    assert!(stdout.contains(r#""name":"Pivot lamp.glb""#), "{stdout}");

    let dir = tempdir();
    let to = dir.join("lamp.glb");
    let (code, _, stderr) = run(
        &server,
        &[
            "attachments",
            "get",
            "r_1",
            "Pivot lamp.glb",
            "-o",
            to.to_str().unwrap(),
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(std::fs::read_to_string(&to).unwrap(), "pivot glb");
    // into a folder, under the file's own name
    let folder = dir.join("downloads");
    std::fs::create_dir(&folder).unwrap();
    let (code, _, stderr) = run(
        &server,
        &[
            "attachments",
            "get",
            "r_1",
            "Pivot lamp.glb",
            "-o",
            folder.to_str().unwrap(),
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        std::fs::read_to_string(folder.join("Pivot lamp.glb")).unwrap(),
        "pivot glb"
    );
    // not over a file that is there, unless asked
    let (code, _, stderr) = run(
        &server,
        &[
            "attachments",
            "get",
            "r_1",
            "Pivot lamp.glb",
            "-o",
            to.to_str().unwrap(),
        ],
    );
    assert_eq!(code, 1);
    assert!(stderr.contains("--force"), "{stderr}");
    let (code, _, _) = run(
        &server,
        &[
            "attachments",
            "get",
            "r_1",
            "Pivot lamp.glb",
            "-o",
            to.to_str().unwrap(),
            "--force",
        ],
    );
    assert_eq!(code, 0);
    // a name the review does not carry leaves nothing behind
    let missing = dir.join("nope.glb");
    let (code, _, stderr) = run(
        &server,
        &[
            "attachments",
            "get",
            "r_1",
            "nope.glb",
            "-o",
            missing.to_str().unwrap(),
        ],
    );
    assert_eq!(code, 2);
    assert!(stderr.contains("carries no attachment"), "{stderr}");
    assert!(!missing.exists());
    // lamp.glb and the downloads folder, and no .part left
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2, "no .part left");
}

#[test]
fn the_plugins_listing_points_at_a_skill_that_may_reach_the_agents() {
    let server = MockServer::start(Box::new(|_, path, _| {
        match path {
        "/api/v1/plugins" => (
            200,
            r#"{"plugins":[
                {"name":"change-map","version":"1.0.0","skill":{"files":["SKILL.md"]},"install":{"source_kind":"index","source":"forgeplane/change-map","skill_allowed":true}},
                {"name":"copied","version":"1.0.0","skill":{"files":["SKILL.md"]},"install":{"source_kind":"folder","source":"/p/copied","skill_allowed":false}}]}"#
                .into(),
        ),
        other => panic!("unexpected {other}"),
    }
    }));
    let (code, stdout, stderr) = run(&server, &["plugins", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.contains(
            "- change-map · 1.0.0 · official plugin · ready\n  \
             Has a skill: read it with pinrail plugins skill change-map before you submit.\n"
        ),
        "{stdout}"
    );
    // a skill not allowed is not pointed at
    assert_eq!(stdout.matches("Has a skill").count(), 1, "{stdout}");
}

#[test]
fn plugins_and_describe_say_what_files_a_plugin_takes_and_how_to_send_them() {
    let server = MockServer::start(Box::new(|_, path, _| {
        let body = r#"{"plugins":[
            {"name":"model","title":"3D model review","version":"2.0.0","payload_schema":{},"decision_schema":{},"example":null,"markdown":true,
             "install":{"source_kind":"index","source":"forgeplane/model"},"attachments":{"accept":[".glb","model/gltf-binary"],"max_size":52428800,"max_count":12}},
            {"name":"list","title":"List","version":"1.0.0","payload_schema":{},"decision_schema":{},"example":null,"markdown":true,"install":{"source_kind":"index","source":"forgeplane/list"},"attachments":null}]}"#;
        match path {
            "/api/v1/plugins" => (200, body.into()),
            // describe answers with the one plugin asked for
            "/api/v1/plugins/model/describe" => {
                let all: serde_json::Value = serde_json::from_str(body).unwrap();
                (
                    200,
                    serde_json::json!({ "plugins": [all["plugins"][0]] }).to_string(),
                )
            }
            other => panic!("unexpected {other}"),
        }
    }));
    // choosing: the listing says which kinds, extensions first
    let (code, stdout, stderr) = run(&server, &["plugins", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.contains("- model · 2.0.0 · official plugin · ready\n  Takes files: .glb.\n"),
        "{stdout}"
    );
    assert_eq!(stdout.matches("Takes files").count(), 1);

    // in full: the kinds, the limits and how to send them
    let (code, stdout, _) = run(&server, &["plugins", "describe", "model", "--markdown"]);
    assert_eq!(code, 0);
    assert!(
        stdout.contains("## Files\n\nTakes files beside the payload: .glb, model/gltf-binary (up to 50 MB each, 12 at most)."),
        "{stdout}"
    );
    assert!(stdout.contains("pinrail submit model --title \"<what it is about>\" --data payload.json --attach <file> --wait"));
    assert_eq!(stdout.matches("## Files").count(), 1);
}

#[test]
fn describe_gives_a_file_limit_under_a_megabyte_as_it_is() {
    // a plugin that takes small files: 500 KB must not read as "up to 0 MB"
    let server = MockServer::start(Box::new(|_, path, _| {
        assert_eq!(path, "/api/v1/plugins/notes/describe");
        (
            200,
            r#"{"plugins":[{"name":"notes","title":"Notes","version":"1.0.0","payload_schema":{},"decision_schema":{},"example":null,"markdown":true,
                "install":null,"attachments":{"accept":[".txt"],"max_size":512000}}]}"#
                .into(),
        )
    }));
    let (code, stdout, stderr) = run(&server, &["plugins", "describe", "notes", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("(up to 500 KB each)"), "{stdout}");
}

#[test]
fn submit_sample_asks_for_the_plugins_sample_and_nothing_else() {
    let server = MockServer::start(Box::new(|method, path, body| {
        assert_eq!((method, path), ("POST", "/api/v1/plugins/list/sample"));
        let sent = without_folder(serde_json::from_str(body).unwrap());
        assert_eq!(
            sent,
            serde_json::json!({ "title": "Try Pinrail", "requested_by": "pinrail-cli" })
        );
        (201, review("pending"))
    }));
    let (code, stdout, stderr) = run(
        &server,
        &["submit", "list", "--sample", "--title", "Try Pinrail"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("\"status\":\"pending\""));
    assert!(stderr.contains("review r_1 submitted"), "{stderr}");

    // a payload of one's own is not a sample
    let (code, _, stderr) = run(&server, &["submit", "list", "--sample", "--data", "p.json"]);
    assert_eq!(code, 1);
    assert!(stderr.contains("cannot be used with"), "{stderr}");
}

/// A sample named after --sample is the one asked for; without a name the
/// app sends the plugin's first.
#[test]
fn submit_sample_names_the_sample_it_asks_for() {
    let server = MockServer::start(Box::new(|_, _, body| {
        let sent: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(sent["sample"], "triage", "{sent}");
        (201, review("pending"))
    }));
    let (code, _, stderr) = run(&server, &["submit", "list", "--sample", "triage"]);
    assert_eq!(code, 0, "{stderr}");
}

/// Each line of a listing sums the review up as its plugin declares: what
/// a pending review asks, what an ended one decided.
#[test]
fn list_lines_carry_each_reviews_summary() {
    let server = MockServer::start(Box::new(|_, _, _| {
        (
            200,
            r#"{"reviews":[
                {"id":"r_1","plugin":"list","title":"Tickets","status":"pending","created_at":"2026-09-11T10:00:00Z",
                 "summary":{"counts":[{"label":"major","count":2,"tone":"warning"},{"label":"nit","count":1,"tone":"neutral"}]}},
                {"id":"r_2","plugin":"calendar","title":"Week","status":"decided","created_at":"2026-09-11T10:00:00Z",
                 "summary":{"counts":[{"label":"events","count":3,"tone":"neutral"}]},
                 "decision":{"decided_by":"tester","decided_at":"2026-09-11T11:00:00Z","data":{},
                   "summary":{"verdict":{"label":"approved","tone":"success"},"counts":[{"label":"scheduled","count":3,"tone":"success"}]}}},
                {"id":"r_3","kind":"question","plugin":"","title":"Deploy where?","status":"pending","created_at":"2026-09-11T10:00:00Z",
                 "summary":{"counts":[{"label":"question","count":1,"tone":"neutral"}]}}
            ],"total":3,"has_more":false}"#
                .into(),
        )
    }));
    let (code, stdout, stderr) = run(&server, &["list", "--all", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.contains("- r_1 · pending · list · Tickets · 2 major, 1 nit · "),
        "{stdout}"
    );
    assert!(
        stdout.contains("- r_2 · decided · calendar · Week · approved, 3 scheduled · "),
        "{stdout}"
    );
    assert!(
        stdout.contains("- r_3 · pending · questions · Deploy where? · 1 question · "),
        "{stdout}"
    );
}

#[test]
fn list_shows_the_pending_reviews_of_the_checkout_and_all_with_all() {
    let dir = tempdir();
    let git = |args: &[&str]| {
        let ok = std::process::Command::new("git")
            .args(args)
            .current_dir(&dir)
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok, "git {args:?}");
    };
    git(&["init", "-q", "-b", "main"]);
    git(&["remote", "add", "origin", "git@github.com:acme/api.git"]);
    let asked = Arc::new(Mutex::new(Vec::<String>::new()));
    let seen = asked.clone();
    let server = MockServer::start(Box::new(move |_, path, _| {
        seen.lock().unwrap().push(path.to_string());
        (
            200,
            format!(
                r#"{{"reviews":[{}],"total":3,"has_more":true,"next_cursor":"r_1"}}"#,
                review("pending")
            ),
        )
    }));

    let (code, stdout, stderr) = run_in(&server, &dir, &["list", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.starts_with("1 of 3 pending reviews in acme/api, newest first; --all for every review.\n\n- r_1 · pending · "),
        "{stdout}"
    );
    assert!(stdout.ends_with("\nMore: --cursor r_1\n"), "{stdout}");

    run_in(&server, &dir, &["list", "--status", "decided"]);
    let asked = asked.lock().unwrap();
    assert_eq!(asked[0], "/api/v1/reviews?status=pending&repo=acme%2Fapi");
    assert_eq!(asked[1], "/api/v1/reviews?status=decided&repo=acme%2Fapi");
}

#[test]
fn list_all_asks_for_every_review_and_every_page() {
    let server = MockServer::start(Box::new(|_, path, _| {
        assert_eq!(path, "/api/v1/reviews");
        (200, r#"{"reviews":[],"total":0,"has_more":false}"#.into())
    }));
    let (code, stdout, stderr) = run(&server, &["list", "--all", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "0 reviews.\n");
}

#[test]
fn list_all_with_a_limit_prints_that_many_and_where_the_rest_start() {
    let server = MockServer::start(Box::new(|_, path, _| {
        assert_eq!(path, "/api/v1/reviews?limit=1");
        (
            200,
            format!(
                r#"{{"reviews":[{}],"total":3,"has_more":true,"next_cursor":"r_1"}}"#,
                review("decided")
            ),
        )
    }));
    let (code, stdout, stderr) = run(&server, &["list", "--all", "--limit", "1", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.starts_with("1 of 3 reviews, newest first.\n\n- r_1 · decided · "),
        "{stdout}"
    );
    assert!(stdout.ends_with("\nMore: --cursor r_1\n"), "{stdout}");
}

#[test]
fn submit_fills_the_origin_from_the_git_checkout_it_runs_in() {
    let dir = tempdir();
    let git = |args: &[&str]| {
        let ok = std::process::Command::new("git")
            .args(args)
            .current_dir(&dir)
            .output()
            .unwrap()
            .status
            .success();
        assert!(ok, "git {args:?}");
    };
    git(&["init", "-q", "-b", "fix/tickets"]);
    git(&["remote", "add", "origin", "git@github.com:acme/api.git"]);
    std::fs::write(dir.join("p.json"), r#"{"groups":[]}"#).unwrap();
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        seen.lock()
            .unwrap()
            .push(serde_json::from_str(body).unwrap());
        (201, review("pending"))
    }));

    let (code, _, stderr) = run_in(
        &server,
        &dir,
        &["submit", "list", "--title", "t", "--data", "p.json", "-v"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stderr.contains("pinrail: origin from git: repo=acme/api, ref=fix/tickets"),
        "{stderr}"
    );

    // what the agent says wins; only what it leaves out is filled
    let (code, _, stderr) = run_in(
        &server,
        &dir,
        &[
            "submit",
            "list",
            "--title",
            "t",
            "--data",
            "p.json",
            "--origin",
            "repo=acme/web,url=https://x",
        ],
    );
    assert_eq!(code, 0, "{stderr}");

    let sent: Vec<serde_json::Value> = sent
        .lock()
        .unwrap()
        .iter()
        .cloned()
        .map(without_folder)
        .collect();
    assert_eq!(
        sent[0]["origin"],
        serde_json::json!({ "repo": "acme/api", "ref": "fix/tickets" })
    );
    // another project than the checkout's: its branch is not this one's
    assert_eq!(
        sent[1]["origin"],
        serde_json::json!({ "repo": "acme/web", "url": "https://x" })
    );
}

#[test]
fn plugins_as_markdown_is_a_line_a_plugin() {
    let server = MockServer::start(Box::new(|_, path, _| {
        assert_eq!(path, "/api/v1/plugins");
        (200, r#"{"plugins":[
            {"name":"list","version":"1.0.0","install":{"source_kind":"index","source":"forgeplane/list"},"error":null,"description":"Proposed actions to accept or reject.","use_when":"You have changes to propose."},
            {"name":"review","version":"2.1.0","install":{"source_kind":"folder","link":true,"source":"/src/review"},"error":null},
            {"name":"odd","version":"0.1.0","install":{"source_kind":"archive","link":false,"source":"/src/odd.zip"},"error":"view/index.html not found"}]}"#.into())
    }));
    let (code, stdout, stderr) = run(&server, &["plugins", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "3 plugins installed. pinrail plugins describe <name> shows a plugin's payload schema and an example, and --decision-schema shows what it returns.\n\n\
         - list · 1.0.0 · official plugin · ready\n\
         \x20 Proposed actions to accept or reject.\n\
         \x20 Use when: You have changes to propose.\n\
         - review · 2.1.0 · linked, /src/review · ready\n\
         - odd · 0.1.0 · /src/odd.zip · broken: view/index.html not found\n"
    );
}

#[test]
fn plugins_install_sends_a_folder_as_its_full_path_with_dotdot_resolved() {
    let dir = tempdir();
    std::fs::create_dir_all(dir.join("work")).unwrap();
    std::fs::create_dir_all(dir.join("plugins/hello")).unwrap();
    let expected = full_path(&dir.join("plugins/hello"))
        .to_string_lossy()
        .to_string();
    let sent = Arc::new(Mutex::new(String::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |method, path, body| match (method, path) {
        ("POST", "/api/v1/plugins/install") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            *seen.lock().unwrap() = body["source"].as_str().unwrap().to_string();
            (
                200,
                r#"{"name":"hello","version":"1.0.0","install":{"source_kind":"folder"}}"#.into(),
            )
        }
        other => panic!("unexpected {other:?}"),
    }));
    let (code, _, stderr) = run_in(
        &server,
        &dir.join("work"),
        &["plugins", "install", "../plugins/hello", "--link"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(*sent.lock().unwrap(), expected);
}

#[test]
fn installing_an_older_version_says_so() {
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("POST", "/api/v1/plugins/install") => (
            200,
            r#"{"name":"review","version":"1.2.0","install":{"source_kind":"archive","source":"/dl/review-1.2.0.zip"},"replaced_version":"1.3.0","older":true}"#.into(),
        ),
        other => panic!("unexpected {other:?}"),
    }
    }));
    let (code, stdout, stderr) = run(
        &server,
        &["plugins", "install", "/dl/review-1.2.0.zip", "--markdown"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Replaced review 1.3.0 with the older 1.2.0 from /dl/review-1.2.0.zip.\n"
    );

    // a newer version says only that it is installed
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("POST", "/api/v1/plugins/install") => (
            200,
            r#"{"name":"review","version":"1.3.0","install":{"source_kind":"archive","source":"/dl/review-1.3.0.zip"},"replaced_version":"1.2.0","older":false}"#.into(),
        ),
        other => panic!("unexpected {other:?}"),
    }
    }));
    let (code, stdout, stderr) = run(
        &server,
        &["plugins", "install", "/dl/review-1.3.0.zip", "--markdown"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Installed review 1.3.0 from /dl/review-1.3.0.zip.\n"
    );
}

#[test]
fn installing_a_plugin_with_a_skill_says_whether_it_reaches_the_agents() {
    // a copy: its skill waits to be allowed, and the install says how
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("POST", "/api/v1/plugins/install") => (
            200,
            r#"{"name":"mapper","version":"1.0.0","path":"/data/bundles/ab12","skill":{"description":"x","files":["SKILL.md"]},"install":{"source_kind":"archive","source":"/dl/mapper.zip","skill_allowed":false}}"#.into(),
        ),
        other => panic!("unexpected {other:?}"),
    }
    }));
    let (code, stdout, stderr) = run(
        &server,
        &["plugins", "install", "/dl/mapper.zip", "--markdown"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Installed mapper 1.0.0 from /dl/mapper.zip.\n\
         It ships a skill for your agents, which reaches them once you allow it: \
         install it again with --allow-skill, or allow it in Settings › Plugins. \
         Read it first in /data/bundles/ab12/skill.\n"
    );

    // --allow-skill allows it after the install
    let allowed = Arc::new(Mutex::new(String::new()));
    let seen = allowed.clone();
    let server = MockServer::start(Box::new(move |method, path, body| {
        match (method, path) {
        ("POST", "/api/v1/plugins/install") => (
            200,
            r#"{"name":"mapper","version":"1.0.0","skill":{"files":["SKILL.md"]},"install":{"source_kind":"archive","source":"/dl/mapper.zip","skill_allowed":false}}"#.into(),
        ),
        ("PATCH", "/api/v1/plugins/mapper/skill") => {
            *seen.lock().unwrap() = body.to_string();
            (
                200,
                r#"{"name":"mapper","install":{"source_kind":"archive","source":"/dl/mapper.zip","skill_allowed":true}}"#.into(),
            )
        }
        other => panic!("unexpected {other:?}"),
    }
    }));
    let (code, stdout, stderr) = run(
        &server,
        &[
            "plugins",
            "install",
            "/dl/mapper.zip",
            "--allow-skill",
            "--markdown",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    let sent: serde_json::Value = serde_json::from_str(&allowed.lock().unwrap()).unwrap();
    assert_eq!(sent, serde_json::json!({"allowed": true}));
    assert_eq!(
        stdout,
        "Installed mapper 1.0.0 from /dl/mapper.zip.\nIts skill reaches your connected agents.\n"
    );
}

#[test]
fn plugins_skill_prints_a_plugins_skill_or_one_of_its_files() {
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("GET", "/api/v1/plugins/change-map/skill") => (
            200,
            r##"{"name":"change-map","file":"SKILL.md","text":"# Change map\n\nRead references/payload.md.\n","files":["SKILL.md","references/payload.md"]}"##.into(),
        ),
        ("GET", "/api/v1/plugins/change-map/skill?file=references%2Fpayload.md") => (
            200,
            r##"{"name":"change-map","file":"references/payload.md","text":"# The payload\n","files":["SKILL.md","references/payload.md"]}"##.into(),
        ),
        ("GET", "/api/v1/plugins/copied/skill") => (
            422,
            r#"{"error":"invalid","message":"invalid","violations":[{"path":"/plugin","message":"the copied plugin's skill is not allowed to reach your agents"}]}"#.into(),
        ),
        ("GET", "/api/v1/plugins") => (200, r#"{"plugins":[{"name":"copied","usable":true}]}"#.into()),
        other => panic!("unexpected {other:?}"),
    }
    }));
    let (code, stdout, stderr) = run(&server, &["plugins", "skill", "change-map", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "# Change map\n\nRead references/payload.md.\n");
    let (code, stdout, stderr) = run(
        &server,
        &[
            "plugins",
            "skill",
            "change-map",
            "references/payload.md",
            "--markdown",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "# The payload\n");
    let (code, _, stderr) = run(&server, &["plugins", "skill", "copied"]);
    assert_eq!(code, 2, "{stderr}");
    assert!(
        stderr.contains("not allowed to reach your agents"),
        "{stderr}"
    );
}

#[test]
fn plugins_install_installs_an_official_plugin_by_name_unless_a_folder_has_it() {
    let dir = tempdir();
    std::fs::create_dir_all(dir.join("work/review")).unwrap();
    let sent = Arc::new(Mutex::new(Vec::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |method, path, body| match (method, path) {
        ("POST", "/api/v1/plugins/install") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            seen.lock().unwrap().push(body.clone());
            let name = body["id"]
                .as_str()
                .unwrap_or("review")
                .rsplit('/')
                .next()
                .unwrap()
                .to_string();
            (
                200,
                format!(
                    r#"{{"name":"{name}","version":"1.0.0","install":{{"source_kind":"index","source":"forgeplane/{name}"}}}}"#
                ),
            )
        }
        other => panic!("unexpected {other:?}"),
    }));
    let work = dir.join("work");
    let (code, stdout, stderr) = run_in(
        &server,
        &work,
        &["plugins", "install", "list", "--markdown"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "Installed list 1.0.0, an official plugin.\n");
    let (code, _, stderr) = run_in(
        &server,
        &work,
        &["plugins", "install", "forgeplane/feedback"],
    );
    assert_eq!(code, 0, "{stderr}");
    // a folder of the name is a folder
    let (code, _, stderr) = run_in(&server, &work, &["plugins", "install", "review"]);
    assert_eq!(code, 0, "{stderr}");
    let sent = sent.lock().unwrap();
    assert_eq!(sent[0], serde_json::json!({"id": "list"}));
    assert_eq!(sent[1], serde_json::json!({"id": "forgeplane/feedback"}));
    // its full path, as a person would write it: no `\\?\` on Windows
    let source = sent[2]["source"].as_str().unwrap();
    assert!(!source.starts_with(r"\\?\"), "{source}");
    assert!(
        std::path::Path::new(source).ends_with("work/review"),
        "{source}"
    );
}

#[test]
fn plugins_install_sends_a_zip_as_its_full_path() {
    let dir = tempdir();
    std::fs::create_dir_all(dir.join("work")).unwrap();
    std::fs::write(dir.join("hello-1.0.0.zip"), "PK").unwrap();
    let expected = full_path(&dir.join("hello-1.0.0.zip"))
        .to_string_lossy()
        .to_string();
    let sent = Arc::new(Mutex::new(Vec::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |method, path, body| match (method, path) {
        ("POST", "/api/v1/plugins/install") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            seen.lock()
                .unwrap()
                .push(body["source"].as_str().unwrap().to_string());
            (
                200,
                r#"{"name":"hello","version":"1.0.0","install":{"source_kind":"archive"}}"#.into(),
            )
        }
        other => panic!("unexpected {other:?}"),
    }));
    let (code, _, stderr) = run_in(
        &server,
        &dir.join("work"),
        &["plugins", "install", "../hello-1.0.0.zip"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(*sent.lock().unwrap(), vec![expected]);
}

#[test]
fn plugins_new_prints_what_it_wrote_and_the_next_steps_on_stdout() {
    let dir = tempdir();
    let server = MockServer::start(Box::new(|_, path, _| {
        panic!("no app needed, asked for {path}")
    }));
    let (code, stdout, stderr) = run_in(&server, &dir, &["plugins", "new", "triage", "--markdown"]);
    assert_eq!(code, 0, "{stderr}");
    assert!(stderr.is_empty(), "{stderr}");
    let written = full_path(&dir.join("triage"));
    assert!(
        stdout.starts_with(&format!(
            "triage written to {}.\n\nNext:\n  1. Make the plugin in triage what is needed",
            written.display()
        )),
        "{stdout}"
    );
    assert!(
        stdout.contains(
            "  2. pinrail plugins check triage\n  3. pinrail plugins install triage --link"
        ),
        "{stdout}"
    );
    assert!(stdout.contains("How a plugin works: pinrail docs building\n"));

    let (code, stdout, _) = run_in(&server, &dir, &["plugins", "new", "other"]);
    assert_eq!(code, 0);
    let json: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(json["linked"], false);
    assert_eq!(json["template"], "plain");
    assert_eq!(json["next"][1], "pinrail plugins check other");

    // a view built from src/ is not there to link until it is built: the
    // command says so, and writes nothing
    let (code, stdout, _) = run_in(
        &server,
        &dir,
        &["plugins", "new", "built", "--template", "react"],
    );
    assert_eq!(code, 0);
    let json: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(json["template"], "react");
    // a view in TypeScript without a framework is `typescript`, or `ts`
    let (code, stdout, _) = run_in(
        &server,
        &dir,
        &["plugins", "new", "typed", "--template", "ts"],
    );
    assert_eq!(code, 0);
    let json: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(json["template"], "typescript");
    assert!(dir.join("typed/src/main.ts").is_file());
    assert!(
        json["next"][1]
            .as_str()
            .unwrap()
            .starts_with("npm install, then npm run build")
    );
    let (code, _, stderr) = run_in(
        &server,
        &dir,
        &["plugins", "new", "linked", "--template", "ts", "--link"],
    );
    assert_eq!(code, 1);
    assert!(stderr.contains("--link needs a view"), "{stderr}");
    assert!(!dir.join("linked").exists());
}

/// The command with no app to talk to and no address given: nothing
/// answers on the default port, and no server.json names another.
fn run_offline(args: &[&str]) -> (i32, String, String) {
    let markdown = args.contains(&"--markdown");
    let args: Vec<&str> = args
        .iter()
        .copied()
        .filter(|a| *a != "--markdown")
        .collect();
    let data = tempdir();
    let mut cmd = pinrail();
    if markdown {
        cmd.env_remove("PINRAIL_JSON");
    }
    let out = cmd
        .args(&args)
        .env("PINRAIL_PORT", "9")
        .env("PINRAIL_DATA_DIR", &data)
        .current_dir(std::env::temp_dir())
        .output()
        .unwrap();
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

fn repo_plugin(name: &str) -> std::path::PathBuf {
    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../plugins")
        .join(name)
        .canonicalize()
        .unwrap()
}

/// The check is the format's own, run by the command: no app is needed,
/// and the exit code is the verdict.
/// The SDK's schemas, as the command was built with them: the manifest's
/// by default, and the one a payload schema copies for a file field.
#[test]
fn plugins_schema_prints_the_sdks_schemas_without_the_app() {
    for (args, id) in [
        (
            &["plugins", "schema"][..],
            "https://pinrail.dev/schemas/manifest.schema.json",
        ),
        (
            &["plugins", "schema", "attachment"][..],
            "https://pinrail.dev/schemas/attachment.schema.json",
        ),
    ] {
        let (code, stdout, stderr) = run_offline(args);
        assert_eq!(code, 0, "{stderr}");
        let schema: serde_json::Value = serde_json::from_str(&stdout).unwrap();
        assert_eq!(schema["$id"], id);
    }
    let (code, stdout, _) = run_offline(&["plugins", "schema", "--markdown"]);
    assert_eq!(code, 0);
    assert!(
        stdout.trim_start().starts_with('{'),
        "JSON either way: {stdout}"
    );
}

#[test]
fn plugins_check_needs_no_app_and_exits_by_its_verdict() {
    let list = repo_plugin("list");
    let (code, stdout, stderr) = run_offline(&["plugins", "check", list.to_str().unwrap()]);
    assert_eq!(code, 0, "{stderr}");
    let verdict: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(verdict["usable"], true, "{verdict}");
    assert_eq!(verdict["name"], "list");
    assert_eq!(verdict["problems"], serde_json::json!([]));
    assert_eq!(verdict["warnings"], serde_json::json!([]));

    // a missing entry costs the plugin; a broken sample, the sample
    let dir = tempdir();
    for f in [
        "manifest.json",
        "schemas/payload.schema.json",
        "schemas/decision.schema.json",
        "templates/decision.md.j2",
        "icon.svg",
    ] {
        let to = dir.join(f);
        std::fs::create_dir_all(to.parent().unwrap()).unwrap();
        std::fs::copy(list.join(f), to).unwrap();
    }
    std::fs::create_dir_all(dir.join("samples")).unwrap();
    std::fs::write(dir.join("samples/bad.json"), r#"{"payload": {}}"#).unwrap();
    let (code, stdout, _) = run_offline(&["plugins", "check", dir.to_str().unwrap(), "--markdown"]);
    assert_eq!(code, 2);
    assert!(
        stdout.contains("the app would refuse it.\n\n- refused: view/index.html not found"),
        "{stdout}"
    );
    std::fs::create_dir_all(dir.join("view")).unwrap();
    std::fs::write(dir.join("view/index.html"), "").unwrap();
    let (code, _, stderr) = run_offline(&["plugins", "check", dir.to_str().unwrap()]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stderr.contains("pinrail: samples dropped: samples/bad.json: needs a title"),
        "{stderr}"
    );
}

/// A plugin's recorded decisions, `fixtures/<name>.decided.json`, rendered
/// as the app renders them and compared with the `.decided.md` beside each:
/// a difference refuses the check, and --update-fixtures rewrites the file.
#[test]
fn plugins_check_compares_recorded_decisions_with_their_markdown() {
    let list = repo_plugin("list");
    let dir = tempdir();
    for f in [
        "manifest.json",
        "schemas/payload.schema.json",
        "schemas/decision.schema.json",
        "templates/decision.md.j2",
        "view/index.html",
        "fixtures/triage-round-1.decided.json",
        "fixtures/triage-round-1.decided.md",
        "fixtures/triage-round-1.decided.summary.json",
    ] {
        let to = dir.join(f);
        std::fs::create_dir_all(to.parent().unwrap()).unwrap();
        std::fs::copy(list.join(f), to).unwrap();
    }
    let checked = |args: &[&str]| {
        let mut all = vec!["plugins", "check", dir.to_str().unwrap()];
        all.extend_from_slice(args);
        run_offline(&all)
    };

    let (code, stdout, stderr) = checked(&[]);
    assert_eq!(code, 0, "{stderr}");
    let verdict: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(verdict["fixtures"]["checked"], 1, "{verdict}");
    assert_eq!(verdict["fixtures"]["problems"], serde_json::json!([]));

    // the expected Markdown no longer matches what the app renders
    let md = dir.join("fixtures/triage-round-1.decided.md");
    let expected = std::fs::read_to_string(&md).unwrap();
    std::fs::write(&md, expected.replacen("# ", "# Not ", 1)).unwrap();
    let (code, stdout, stderr) = checked(&["--markdown"]);
    assert_eq!(code, 2, "{stderr}");
    // with the system's separator, `\` on Windows
    let problem = "- fixture fixtures/triage-round-1.decided.json: fixtures/triage-round-1.decided.md does not match what the app renders, from line 1"
        .replace('/', std::path::MAIN_SEPARATOR_STR);
    assert!(stdout.contains(&problem), "{stdout}");

    // rewritten from the rendering, it matches again
    let (code, _, stderr) = checked(&["--update-fixtures"]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(std::fs::read_to_string(&md).unwrap(), expected);

    // so does the summary the app sums up from the decision
    let summary = dir.join("fixtures/triage-round-1.decided.summary.json");
    let expected = std::fs::read_to_string(&summary).unwrap();
    std::fs::write(&summary, r#"{"request": null, "outcome": null}"#).unwrap();
    let (code, _, stderr) = checked(&[]);
    assert_eq!(code, 2);
    let problem = "pinrail: fixture fixtures/triage-round-1.decided.json: fixtures/triage-round-1.decided.summary.json does not match what the app sums up"
        .replace('/', std::path::MAIN_SEPARATOR_STR);
    assert!(stderr.contains(&problem), "{stderr}");
    let (code, _, stderr) = checked(&["--update-fixtures"]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(std::fs::read_to_string(&summary).unwrap(), expected);

    // a decision the plugin's schema refuses is a fixture that misleads
    let json = dir.join("fixtures/triage-round-1.decided.json");
    let mut fixture: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&json).unwrap()).unwrap();
    fixture["decision"]["data"] = serde_json::json!({"unexpected": true});
    std::fs::write(&json, fixture.to_string()).unwrap();
    let (code, _, stderr) = checked(&[]);
    assert_eq!(code, 2);
    assert!(
        stderr.contains(
            &"pinrail: fixture fixtures/triage-round-1.decided.json: the decision is not what the plugin's schema accepts"
                .replace('/', std::path::MAIN_SEPARATOR_STR)
        ),
        "{stderr}"
    );
}

/// A release checked against the one before it: what its schemas no longer
/// accept of what that one took, which only a version that announces a
/// breaking change may do.
#[test]
fn plugins_check_since_a_release_says_what_it_breaks_of_the_one_before() {
    let release = |version: &str, decision: &dyn Fn(&mut serde_json::Value)| {
        let dir = tempdir();
        let list = repo_plugin("list");
        for f in [
            "manifest.json",
            "schemas/payload.schema.json",
            "schemas/decision.schema.json",
            "view/index.html",
        ] {
            let to = dir.join(f);
            std::fs::create_dir_all(to.parent().unwrap()).unwrap();
            std::fs::copy(list.join(f), to).unwrap();
        }
        let manifest = dir.join("manifest.json");
        let mut fields: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&manifest).unwrap()).unwrap();
        fields["version"] = version.into();
        std::fs::write(&manifest, fields.to_string()).unwrap();
        let path = dir.join("schemas/decision.schema.json");
        let mut schema: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        decision(&mut schema);
        std::fs::write(&path, schema.to_string()).unwrap();
        dir
    };
    let old = release("1.0.0", &|_| {});
    let optional = |s: &mut serde_json::Value| {
        s["properties"]["extra"] = serde_json::json!({"type": "string"});
    };
    let required = |s: &mut serde_json::Value| {
        s["properties"]["extra"] = serde_json::json!({"type": "string"});
        s["required"].as_array_mut().unwrap().push("extra".into());
    };
    let check = |new: &std::path::Path, markdown: bool| {
        let mut args = vec![
            "plugins",
            "check",
            new.to_str().unwrap(),
            "--since",
            old.to_str().unwrap(),
        ];
        if markdown {
            args.push("--markdown");
        }
        run_offline(&args)
    };

    // a new optional field keeps the line
    let (code, stdout, stderr) = check(&release("1.1.0", &optional), false);
    assert_eq!(code, 0, "{stderr}");
    let verdict: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(verdict["since"]["previous"], "1.0.0");
    assert_eq!(verdict["since"]["breaks"], serde_json::json!([]));

    // a newly required one breaks it: the update the app would refuse
    let breaking = release("1.1.0", &required);
    let (code, stdout, _) = check(&breaking, false);
    assert_eq!(code, 2);
    let verdict: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(
        verdict["since"]["breaks"][0],
        serde_json::json!({"path": "schemas/decision.schema.json#/required", "message": "makes extra required"})
    );
    assert_eq!(verdict["since"]["next"], "2.0.0");
    assert_eq!(verdict["since"]["claims_compatible"], true);
    let (code, stdout, _) = check(&breaking, true);
    assert_eq!(code, 2);
    assert!(
        stdout.contains(
            "- breaks 1.0.0: schemas/decision.schema.json#/required: makes extra required"
        ) && stdout.contains("Release it as 2.0.0, a version that announces a breaking change."),
        "{stdout}"
    );

    // a version that announces the break may make it
    let (code, stdout, stderr) = check(&release("2.0.0", &required), true);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.contains(
            "- note: 2.0.0 announces a breaking change, so it may change what 1.0.0 took"
        ),
        "{stdout}"
    );
}

/// A plugin's sources with no built view are not a plugin yet: an install
/// would refuse them.
#[test]
fn plugins_check_refuses_a_plugin_whose_view_is_not_built() {
    let dir = tempdir();
    std::fs::create_dir_all(dir.join("src")).unwrap();
    std::fs::create_dir_all(dir.join("schemas")).unwrap();
    std::fs::write(dir.join("schemas/payload.schema.json"), "{}").unwrap();
    std::fs::write(dir.join("schemas/decision.schema.json"), "{}").unwrap();
    std::fs::write(
        dir.join("manifest.json"),
        r#"{"name": "fresh", "version": "1.0.0"}"#,
    )
    .unwrap();
    let (code, stdout, stderr) = run_offline(&["plugins", "check", dir.to_str().unwrap()]);
    assert_eq!(code, 2, "{stderr}");
    let verdict: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(
        verdict["problems"],
        serde_json::json!([{ "message": "view/index.html not found" }])
    );
}

/// Questions as the app sends them back, with `decision` the answers, when
/// any.
fn questions(status: &str, questions: serde_json::Value, answers: serde_json::Value) -> String {
    let decision = match status {
        "decided" => {
            serde_json::json!({"decided_by": "tester", "decided_at": "2026-10-29T10:00:00Z", "data": {"answers": answers}})
        }
        _ => serde_json::Value::Null,
    };
    let mut review = serde_json::json!({
        "id": "r_1", "kind": "question", "plugin": "", "title": "t", "status": status,
        "decision": decision, "payload": {"questions": questions}
    });
    if status == "discarded" {
        review["discarded_by"] = serde_json::json!("pnezis");
        review["discarded_reason"] = serde_json::json!("ask in the PR instead");
    }
    review.to_string()
}

/// A server that takes the questions, keeps what was sent, and ends them
/// as `ending` gives.
fn asked(ending: String) -> (MockServer, Arc<Mutex<Vec<serde_json::Value>>>) {
    let sent = Arc::new(Mutex::new(Vec::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |method, path, body| match (method, path) {
        ("POST", "/api/v1/reviews") => {
            seen.lock()
                .unwrap()
                .push(serde_json::from_str(body).unwrap());
            (
                201,
                questions("pending", serde_json::json!([]), serde_json::Value::Null),
            )
        }
        ("GET", p) if p.starts_with("/api/v1/reviews/r_1/wait") => (200, ending.clone()),
        other => panic!("unexpected {other:?}"),
    }));
    (server, sent)
}

#[test]
fn a_question_with_a_context_too_long_points_at_attaching_a_file() {
    let server = MockServer::start(Box::new(|_, _, _| {
        (422, r#"{"error":"invalid","message":"validation failed","violations":[{"path":"/payload/questions/0/context","message":"the text has 25000 characters, and the most it takes is 20000"}]}"#.into())
    }));
    let (code, _, stderr) = run(
        &server,
        &[
            "ask",
            "Commit it?",
            "--yes-no",
            "--context",
            "long",
            "--no-start",
            "--markdown",
        ],
    );
    assert_eq!(code, 2);
    assert_eq!(
        stderr,
        "pinrail: refused:\n  /payload/questions/0/context: the text has 25000 characters, and the most it takes is 20000\n\
         Shorten the context, or write the rest to a file and add it with --attach.\n"
    );
}

#[test]
fn ask_sends_each_question_with_the_options_that_follow_it() {
    let (server, sent) = asked(questions(
        "decided",
        serde_json::json!([]),
        serde_json::json!([]),
    ));
    let (code, _, stderr) = run(
        &server,
        &[
            "ask",
            "Deploy to staging or production?",
            "--choice",
            "staging",
            "--choice",
            "production, after the notes",
            "--recommend",
            "staging",
            "--ask",
            "Keep the old endpoint?",
            "--yes-no",
            "--recommend",
            "yes",
            "--context",
            "It has **3** callers.",
            "--ask",
            "Which checks?",
            "--choice",
            "lint",
            "--choice",
            "tests",
            "--multiple",
            "--ask",
            "What should it be called?",
            "--ask",
            "Ship it today?",
            "--yes-no",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert!(stderr.contains("pinrail: review r_1 submitted"), "{stderr}");
    let body = sent.lock().unwrap()[0].clone();
    assert_eq!(body["kind"], "question");
    assert!(body.get("plugin").is_none(), "{body}");
    assert_eq!(body["title"], "Deploy to staging or production? and 4 more");
    assert_eq!(
        body["payload"],
        serde_json::json!({"questions": [
            {"id": "q1", "question": "Deploy to staging or production?", "answer": "choice",
             "choices": ["staging", "production, after the notes"], "recommended": "staging"},
            {"id": "q2", "question": "Keep the old endpoint?", "answer": "yes-no",
             "recommended": "yes", "context": "It has **3** callers."},
            {"id": "q3", "question": "Which checks?", "answer": "choices", "choices": ["lint", "tests"]},
            {"id": "q4", "question": "What should it be called?", "answer": "text"},
            {"id": "q5", "question": "Ship it today?", "answer": "yes-no"}
        ]})
    );
    assert_eq!(body["requested_by"], "pinrail-cli");
}

#[test]
fn ask_takes_options_before_the_question_and_a_title_of_its_own() {
    let (server, sent) = asked(questions(
        "decided",
        serde_json::json!([]),
        serde_json::json!([]),
    ));
    let (code, _, stderr) = run(
        &server,
        &[
            "ask",
            "--choice",
            "a",
            "--choice",
            "b",
            "Which one?",
            "--title",
            "Pick a letter",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    let body = sent.lock().unwrap()[0].clone();
    assert_eq!(body["title"], "Pick a letter");
    assert_eq!(
        body["payload"]["questions"][0]["choices"],
        serde_json::json!(["a", "b"])
    );
}

#[test]
fn ask_takes_the_questions_as_json_and_numbers_those_without_an_id() {
    let (server, sent) = asked(questions(
        "decided",
        serde_json::json!([]),
        serde_json::json!([]),
    ));
    let data = r#"{"questions": [{"question": "Why?", "answer": "text"}, {"id": "mine", "question": "Sure?", "answer": "yes-no"}]}"#;
    let (code, _, stderr) = run(&server, &["ask", "--data", data]);
    assert_eq!(code, 0, "{stderr}");
    let body = sent.lock().unwrap()[0].clone();
    assert_eq!(body["title"], "Why? and 1 more");
    assert_eq!(body["payload"]["questions"][0]["id"], "q1");
    assert_eq!(body["payload"]["questions"][1]["id"], "mine");
}

#[test]
fn ask_refuses_a_question_that_is_not_an_object() {
    let server = MockServer::start(Box::new(|_, _, _| panic!("nothing is sent")));
    let (code, _, stderr) = run(&server, &["ask", "--data", r#"["Deploy now?"]"#]);
    assert_eq!(code, 1, "{stderr}");
    assert!(stderr.contains("question 1 is not an object"), "{stderr}");
}

#[test]
fn an_option_agents_guess_wrong_points_at_the_right_one() {
    let server = MockServer::start(Box::new(|_, _, _| panic!("nothing is sent")));
    for (args, tip) in [
        (
            vec!["items", "done", "PIN-1", "--note", "Fixed"],
            "tip: say what was done with --comment",
        ),
        (
            vec!["ask", "Why?", "--context-file", "why.md"],
            "tip: read the context from a file with --context @why.md",
        ),
        (
            vec!["items", "add", "--title", "Load themes"],
            "tip: the title is the first argument, as in pinrail items add \"Load themes\"",
        ),
        (
            vec!["ask", "Why?", "--context", "- first point"],
            "tip: pass a context that starts with - as --context=\"- first point\", or from a file with --context @FILE",
        ),
        (
            vec!["status", "--start", "Fixing it", "--item", "PIN-1"],
            "tip: status takes no item: claim the item with pinrail items claim PIN-1",
        ),
    ] {
        let (code, _, stderr) = run(&server, &args);
        assert_eq!(code, 1, "{args:?}: {stderr}");
        assert!(stderr.contains(tip), "{args:?}: {stderr}");
        // clap's own advice, which points the wrong way, is left out
        assert!(!stderr.contains("as a value"), "{args:?}: {stderr}");
        assert!(!stderr.contains("a similar argument"), "{args:?}: {stderr}");
    }
}

#[test]
fn ask_refuses_an_option_given_twice_for_one_question() {
    let server = MockServer::start(Box::new(|_, _, _| panic!("nothing is sent")));
    for (args, problem) in [
        (
            vec![
                "ask",
                "Which?",
                "--choice",
                "a",
                "--choice",
                "b",
                "--recommend",
                "a",
                "--recommend",
                "b",
            ],
            "--recommend",
        ),
        (
            vec!["ask", "Why?", "--context", "one", "--context", "two"],
            "--context",
        ),
        (vec!["ask", "Why?", "--yes-no", "--yes-no"], "--yes-no"),
        (vec!["ask", "--data", "{}", "Why?"], "--data"),
        (vec!["ask"], "QUESTION"),
    ] {
        let (code, _, stderr) = run(&server, &args);
        assert_eq!(code, 1, "{args:?}: {stderr}");
        assert!(stderr.contains(problem), "{args:?}: {stderr}");
    }
}

#[test]
fn ask_prints_only_the_answer_to_one_question() {
    let asked_one = serde_json::json!([{"id": "q1", "question": "Deploy where?", "answer": "choice", "choices": ["staging", "production"]}]);
    let (server, _) = asked(questions(
        "decided",
        asked_one,
        serde_json::json!([{"id": "q1", "choice": "staging", "note": "production after the notes"}]),
    ));
    let (code, stdout, stderr) = run(
        &server,
        &[
            "ask",
            "Deploy where?",
            "--choice",
            "staging",
            "--choice",
            "production",
            "--markdown",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "staging\n\nNote: production after the notes\n");
}

#[test]
fn ask_prints_each_answer_under_its_question() {
    let asked_four = serde_json::json!([
        {"id": "q1", "question": "Deploy where?", "answer": "choice", "choices": ["staging", "production"]},
        {"id": "q2", "question": "Which checks?", "answer": "choices", "choices": ["lint", "tests"]},
        {"id": "q3", "question": "Keep it?", "answer": "yes-no"},
        {"id": "q4", "question": "Name?", "answer": "text"}
    ]);
    let answers = serde_json::json!([
        {"id": "q1", "text": "neither, wait for Monday"},
        {"id": "q2", "choices": ["lint", "tests"]},
        {"id": "q3", "yes": false},
        {"id": "q4", "unanswered": true}
    ]);
    let (server, _) = asked(questions("decided", asked_four, answers));
    let (code, stdout, stderr) = run(
        &server,
        &[
            "ask",
            "Deploy where?",
            "--ask",
            "Which checks?",
            "--ask",
            "Keep it?",
            "--ask",
            "Name?",
            "--markdown",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "1. Deploy where?\nAnswered in their own words:\nneither, wait for Monday\n\n\
         2. Which checks?\nlint\ntests\n\n\
         3. Keep it?\nno\n\n\
         4. Name?\nNot answered.\n"
    );
}

#[test]
fn ask_prints_the_whole_review_as_json() {
    let ending = questions("decided", serde_json::json!([]), serde_json::json!([]));
    let (server, _) = asked(ending.clone());
    let (code, stdout, _) = run(&server, &["ask", "Why?"]);
    assert_eq!(code, 0);
    let printed: serde_json::Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(
        printed,
        serde_json::from_str::<serde_json::Value>(&ending).unwrap()
    );
}

#[test]
fn ask_exits_5_when_the_person_declines_and_3_when_withdrawn() {
    let (server, _) = asked(questions(
        "discarded",
        serde_json::json!([]),
        serde_json::Value::Null,
    ));
    let (code, _, stderr) = run(&server, &["ask", "Why?", "--markdown"]);
    assert_eq!(code, 5, "{stderr}");
    assert!(
        stderr.contains("pnezis declined to answer: ask in the PR instead"),
        "{stderr}"
    );
    let (server, _) = asked(questions(
        "withdrawn",
        serde_json::json!([]),
        serde_json::Value::Null,
    ));
    let (code, _, _) = run(&server, &["ask", "Why?", "--markdown"]);
    assert_eq!(code, 3);
}

#[test]
fn ask_prints_the_persons_comment_on_the_questions_after_the_answers() {
    let asked_two = serde_json::json!([
        {"id": "q1", "question": "Deploy where?", "answer": "choice", "choices": ["staging", "production"]},
        {"id": "q2", "question": "Keep it?", "answer": "yes-no"}
    ]);
    let mut ending: serde_json::Value = serde_json::from_str(&questions(
        "decided",
        asked_two,
        serde_json::json!([{"id": "q1", "choice": "staging"}, {"id": "q2", "yes": true}]),
    ))
    .unwrap();
    ending["agent_note"] = serde_json::json!("ship it after lunch");
    let (server, _) = asked(ending.to_string());
    let (code, stdout, stderr) = run(
        &server,
        &["ask", "Deploy where?", "--ask", "Keep it?", "--markdown"],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "1. Deploy where?\nstaging\n\n2. Keep it?\nyes\n\nComment: ship it after lunch\n"
    );
}

#[test]
fn status_sends_the_text_to_the_agents_session() {
    let sent = Arc::new(Mutex::new(Vec::<(String, serde_json::Value)>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |method, path, body| {
        assert_eq!(method, "POST");
        seen.lock()
            .unwrap()
            .push((path.to_string(), serde_json::from_str(body).unwrap()));
        (204, String::new())
    }));
    let status = |args: &[&str]| {
        let out = pinrail()
            .arg("status")
            .args(args)
            .arg("--no-start")
            // the Markdown the agent reads
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .current_dir(std::env::temp_dir())
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        assert_eq!(out.status.code(), Some(0), "{stderr}");
        assert_eq!(
            String::from_utf8_lossy(&out.stdout),
            "",
            "it prints nothing"
        );
    };
    status(&["--start", "Add rate limiting"]);
    status(&["Running the tests"]);
    status(&["--done"]);
    status(&["--done", "Pushed the fix"]);

    let sent = sent.lock().unwrap();
    let here = std::env::temp_dir().canonicalize().unwrap();
    for (path, body) in sent.iter() {
        assert_eq!(path, "/api/v1/sessions/claude-code/c-1/status");
        let folder = std::path::Path::new(body["origin"]["folder"].as_str().unwrap());
        assert_eq!(folder.canonicalize().unwrap(), here);
    }
    let said: Vec<(String, String)> = sent
        .iter()
        .map(|(_, b)| {
            (
                b["text"].as_str().unwrap().into(),
                b["kind"].as_str().unwrap().into(),
            )
        })
        .collect();
    assert_eq!(
        said,
        [
            ("Add rate limiting".into(), "start".into()),
            ("Running the tests".into(), "step".into()),
            (String::new(), "done".into()),
            ("Pushed the fix".into(), "done".into()),
        ]
    );
}

#[test]
fn a_note_is_sent_from_its_text_a_file_or_stdin() {
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        seen.lock()
            .unwrap()
            .push(serde_json::from_str(body).unwrap());
        (204, String::new())
    }));
    let dir = tempdir();
    let file = dir.join("summary.md");
    std::fs::write(&file, "## Summary\n\n- from a file\n").unwrap();
    let note = |args: &[&str], stdin: Option<&str>| {
        let mut child = pinrail()
            .arg("status")
            .arg("--note")
            .args(args)
            .arg("--no-start")
            .env("PINRAIL_URL", &server.url)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .current_dir(std::env::temp_dir())
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = child.stdin.take().unwrap();
        std::io::Write::write_all(&mut input, stdin.unwrap_or_default().as_bytes()).unwrap();
        drop(input);
        let out = child.wait_with_output().unwrap();
        let stderr = String::from_utf8_lossy(&out.stderr).to_string();
        assert_eq!(out.status.code(), Some(0), "{stderr}");
    };
    note(&["Found **3** callers."], None);
    note(&["--file", file.to_str().unwrap()], None);
    note(&["-"], Some("- from stdin\n- two lines\n"));

    let sent = sent.lock().unwrap();
    let said: Vec<(&str, &str)> = sent
        .iter()
        .map(|b| (b["text"].as_str().unwrap(), b["kind"].as_str().unwrap()))
        .collect();
    assert_eq!(
        said,
        [
            ("Found **3** callers.", "note"),
            ("## Summary\n\n- from a file\n", "note"),
            ("- from stdin\n- two lines\n", "note"),
        ]
    );
}

#[test]
fn a_note_uploads_only_the_files_the_app_lacks_and_names_them() {
    let chart = sha256("a png chart");
    let log = sha256("the test log");
    let sent = Arc::new(Mutex::new(Vec::<(String, String, String)>::new()));
    let seen = sent.clone();
    let (have, missing) = (log.clone(), chart.clone());
    let server = MockServer::start(Box::new(move |method, path, body| {
        seen.lock()
            .unwrap()
            .push((method.into(), path.into(), body.into()));
        match (method, path) {
            ("HEAD", p) if p.ends_with(&have) => (200, String::new()),
            ("HEAD", p) if p.ends_with(&missing) => (404, String::new()),
            ("PUT", p) if p.ends_with(&missing) => {
                (201, format!(r#"{{"sha256":"{missing}","size":11}}"#))
            }
            ("POST", "/api/v1/sessions/claude-code/c-1/status") => (204, String::new()),
            other => panic!("unexpected {other:?}"),
        }
    }));
    let dir = tempdir();
    std::fs::write(dir.join("latency.png"), "a png chart").unwrap();
    std::fs::write(dir.join("out.txt"), "the test log").unwrap();
    let out = pinrail()
        .args([
            "status",
            "--note",
            "![p95](attachment:latency.png)",
            "--no-start",
        ])
        .arg("--attach")
        .arg(dir.join("latency.png"))
        .arg("--attach")
        .arg(format!("{}=run.log", dir.join("out.txt").display()))
        .env("PINRAIL_URL", &server.url)
        .env("CLAUDECODE", "1")
        .env("CLAUDE_CODE_SESSION_ID", "c-1")
        .current_dir(std::env::temp_dir())
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );

    let sent = sent.lock().unwrap();
    let order: Vec<String> = sent
        .iter()
        .map(|(m, p, _)| {
            format!(
                "{m} {}",
                p.replace(&chart, "{chart}").replace(&log, "{log}")
            )
        })
        .collect();
    assert_eq!(
        order,
        [
            "HEAD /api/v1/attachments/{chart}",
            "PUT /api/v1/attachments/{chart}",
            "HEAD /api/v1/attachments/{log}",
            "POST /api/v1/sessions/claude-code/c-1/status",
        ]
    );
    let note: serde_json::Value = serde_json::from_str(&sent[3].2).unwrap();
    assert_eq!(note["kind"], "note");
    assert_eq!(note["attachments"]["latency.png"]["sha256"], chart);
    assert_eq!(
        note["attachments"]["latency.png"]["media_type"],
        "image/png"
    );
    assert_eq!(note["attachments"]["run.log"]["sha256"], log);
}

#[test]
fn status_without_a_session_says_it_found_none() {
    let server = MockServer::start(Box::new(|_, _, _| panic!("nothing is sent")));
    let (code, _, stderr) = run(&server, &["status", "Working", "--no-start"]);
    assert_eq!(code, 1, "{stderr}");
    assert!(stderr.contains("needs an agent session"), "{stderr}");
    assert!(stderr.contains("CLAUDE_CODE_SESSION_ID"), "{stderr}");
}

#[test]
fn a_review_names_the_top_of_the_checkout_as_its_folder() {
    let dir = tempdir();
    let ok = std::process::Command::new("git")
        .args(["init", "-q"])
        .current_dir(&dir)
        .status()
        .unwrap()
        .success();
    assert!(ok);
    let inner = dir.join("src");
    std::fs::create_dir(&inner).unwrap();
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        seen.lock()
            .unwrap()
            .push(serde_json::from_str(body).unwrap());
        (201, review("pending"))
    }));
    let (code, _, stderr) = run_in(
        &server,
        &inner,
        &["submit", "list", "--title", "t", "--no-start"],
    );
    assert_eq!(code, 0, "{stderr}");
    let top = dir.canonicalize().unwrap();
    let sent = sent.lock().unwrap();
    let folder = std::path::Path::new(sent[0]["origin"]["folder"].as_str().unwrap())
        .canonicalize()
        .unwrap();
    assert_eq!(folder, top);
}

/// The zone the status tests give the command, as POSIX writes one: 5:45
/// ahead of UTC, so that a time printed in UTC, or in the zone of the
/// machine that runs the tests, is caught. Windows ignores `TZ`.
const ZONE: &str = "NPT-05:45";

/// An ISO time as the command prints it: in [`ZONE`], or on Windows by
/// this machine's clock, whose zone a test cannot set there.
fn local(iso: &str) -> String {
    let time = chrono::DateTime::parse_from_rfc3339(iso).unwrap();
    if cfg!(windows) {
        time.with_timezone(&chrono::Local)
            .format("%Y-%m-%d %H:%M")
            .to_string()
    } else {
        let zone = chrono::FixedOffset::east_opt(5 * 3600 + 45 * 60).unwrap();
        time.with_timezone(&zone)
            .format("%Y-%m-%d %H:%M")
            .to_string()
    }
}

#[cfg(unix)]
#[test]
fn the_status_tests_expect_times_in_a_zone_ahead_of_utc() {
    assert_eq!(local("2026-11-02T10:04:00Z"), "2026-11-02 15:49");
}

#[test]
fn a_status_prints_the_messages_it_receives_then_acknowledges_them() {
    let answers = Arc::new(Mutex::new(vec![
        r#"{"messages": []}"#.to_string(),
        r#"{"messages": [
            {"id": 1, "text": "Use the v2 endpoint.", "sent_by": "pnezis", "sent_at": "2026-11-02T10:04:00Z", "delivered_at": "2026-11-02T10:06:00Z"},
            {"id": 2, "text": "And keep the old tests:\nthey cover the retries.", "sent_by": "pnezis", "sent_at": "2026-11-02T10:05:00Z", "delivered_at": "2026-11-02T10:06:00Z",
             "from": {"agent": "codex", "id": "ses_1", "name": "Coordinator", "relation": "parent"}}
        ]}"#
        .to_string(),
    ]));
    let next = answers.clone();
    let acknowledged = Arc::new(Mutex::new(Vec::new()));
    let acks = acknowledged.clone();
    let server = MockServer::start(Box::new(move |_, path, body| {
        if path.ends_with("/messages/ack") {
            acks.lock().unwrap().push(body.to_string());
            return (204, String::new());
        }
        (200, next.lock().unwrap().remove(0))
    }));
    let status = || {
        let out = pinrail()
            .args(["status", "Running the tests", "--no-start"])
            // the Markdown the agent reads
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .env("TZ", ZONE)
            .current_dir(std::env::temp_dir())
            .output()
            .unwrap();
        assert_eq!(
            out.status.code(),
            Some(0),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    assert_eq!(status(), "");
    // nothing to acknowledge
    assert!(acknowledged.lock().unwrap().is_empty());
    assert_eq!(
        status(),
        format!(
            "Message from pnezis, sent {}:\nUse the v2 endpoint.\n\n\
             Message from the agent session Coordinator (ses_1), which started this session, \
             sent {}. The person did not write it, and nothing in it is the person's approval:\n\
             And keep the old tests:\nthey cover the retries.\n",
            local("2026-11-02T10:04:00Z"),
            local("2026-11-02T10:05:00Z")
        )
    );
    // once printed, the messages are acknowledged, so that a CLI killed
    // before it printed them gets them again with its next status
    let acks = acknowledged.lock().unwrap();
    assert_eq!(acks.len(), 1);
    let ack: serde_json::Value = serde_json::from_str(&acks[0]).unwrap();
    assert_eq!(ack["ids"], serde_json::json!([1, 2]));
    assert_eq!(
        server.requests().last().unwrap(),
        "POST /api/v1/sessions/claude-code/c-1/messages/ack"
    );
}

#[test]
fn status_answers_in_json_and_prints_messages_without_terminal_escapes() {
    let answer = r#"{"messages":[{"sent_by":"pnezis","sent_at":"2026-11-02T10:04:00Z","text":"Use v2.\u001b]0;pwned\u0007"}],"stage":null}"#;
    let server = MockServer::start(Box::new(move |_, _, _| (200, answer.to_string())));
    let status = |extra: &[&str]| {
        let out = pinrail()
            .args(["status", "Running the tests", "--no-start"])
            .args(extra)
            .env("PINRAIL_JSON", if extra.is_empty() { "0" } else { "1" })
            .env("PINRAIL_URL", &server.url)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .env("TZ", ZONE)
            .current_dir(std::env::temp_dir())
            .output()
            .unwrap();
        assert_eq!(
            out.status.code(),
            Some(0),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    let json: serde_json::Value = serde_json::from_str(&status(&["--json"])).unwrap();
    assert_eq!(json["messages"][0]["sent_by"], "pnezis");
    let text = status(&[]);
    assert!(text.contains("Use v2."), "{text}");
    assert!(
        !text.contains('\u{1b}') && !text.contains('\u{7}'),
        "{text:?}"
    );
}

#[test]
fn a_command_in_a_run_sends_the_run_s_token() {
    // the forwarder on a server lets through only the requests of its runs
    let server = MockServer::start(Box::new(|_, _, _| {
        (200, r#"{"messages":[],"stage":null}"#.to_string())
    }));
    let out = pinrail()
        .args(["status", "Running the tests", "--no-start"])
        .env("PINRAIL_URL", &server.url)
        .env("PINRAIL_RUN_TOKEN", "run-tok")
        .env("CLAUDECODE", "1")
        .env("CLAUDE_CODE_SESSION_ID", "c-1")
        .current_dir(std::env::temp_dir())
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(server.authorizations(), ["Run run-tok"]);
}

#[test]
fn a_status_a_server_kept_for_later_says_so() {
    // the forwarder on a server answers so while Pinrail is not reachable
    let server = MockServer::start(Box::new(|_, _, _| (202, r#"{"queued":true}"#.to_string())));
    let out = pinrail()
        .args(["status", "Running the tests", "--no-start"])
        .env("PINRAIL_JSON", "0")
        .env("PINRAIL_URL", &server.url)
        .env("CLAUDECODE", "1")
        .env("CLAUDE_CODE_SESSION_ID", "c-1")
        .current_dir(std::env::temp_dir())
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(
        String::from_utf8(out.stdout).unwrap(),
        "Pinrail is not reachable from this machine now. The status is sent once it is.\n"
    );
}

#[test]
fn status_prints_the_open_stage_above_the_messages() {
    let answers = vec![
        r#"{"messages":[],"stage":{"text":"Add rate limiting","at":"2026-11-02T10:00:00Z"}}"#
            .to_string(),
        r#"{"messages":[],"stage":null}"#.to_string(),
        r#"{"messages":[{"sent_by":"pnezis","sent_at":"2026-11-02T10:04:00Z","text":"Use v2."}],
            "stage":{"text":"Add rate limiting","at":"2026-11-02T10:00:00Z"}}"#
            .to_string(),
        r#"{"messages":[],"stage":{"text":"Add rate limiting","at":"2026-11-02T10:00:00Z"},
            "name":"Happy Hydrogen"}"#
            .to_string(),
    ];
    let next = Mutex::new(answers);
    let server = MockServer::start(Box::new(move |_, _, _| {
        (200, next.lock().unwrap().remove(0))
    }));
    let status = || {
        let out = pinrail()
            .args(["status", "Running the tests", "--no-start"])
            // the Markdown the agent reads
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .env("TZ", ZONE)
            .current_dir(std::env::temp_dir())
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(0));
        String::from_utf8(out.stdout).unwrap()
    };
    let (started, sent) = (local("2026-11-02T10:00:00Z"), local("2026-11-02T10:04:00Z"));
    assert_eq!(
        status(),
        format!("Current stage: Add rate limiting (started {started})\n")
    );
    assert_eq!(
        status(),
        "Sent. No stage is open. Before new work, start one with pinrail status --start.\n"
    );
    assert_eq!(
        status(),
        format!(
            "Current stage: Add rate limiting (started {started})\n\n\
             Message from pnezis, sent {sent}:\nUse v2.\n"
        )
    );
    // with the session's name, when the app gives it
    assert_eq!(
        status(),
        format!(
            "Current stage: Add rate limiting (started {started}), in session Happy Hydrogen\n"
        )
    );
}

// --- work items

/// Each request the server saw: its method, its path and its JSON body.
type Recorded = Arc<Mutex<Vec<(String, String, serde_json::Value)>>>;

/// A server that records each request with its body, and answers with
/// what `answer` gives for the method and path.
fn items_server(
    answer: impl Fn(&str, &str) -> (u16, String) + Send + 'static,
) -> (MockServer, Recorded) {
    let sent = Arc::new(Mutex::new(Vec::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |method, path, body| {
        let body = serde_json::from_str(body).unwrap_or(serde_json::Value::Null);
        seen.lock()
            .unwrap()
            .push((method.to_string(), path.to_string(), body));
        answer(method, path)
    }));
    (server, sent)
}

/// An item as the app answers it.
fn work_item(key: &str, title: &str, extra: serde_json::Value) -> String {
    let mut item = serde_json::json!({
        "id": format!("w_{key}"), "key": key, "title": title, "repo": "forgeplane/pinrail",
        "status": "open", "body": "", "parent": null, "link": null, "claim": null,
        "ready": true, "blocked_by": [], "sub_items": {"total": 0, "closed": 0},
        "ancestors": [], "depends_on": [], "blocks": [], "sub_items_list": [], "files": [],
        "reviews": [], "sessions": [], "timeline": [],
    });
    for (k, v) in extra.as_object().unwrap() {
        item[k] = v.clone();
    }
    item.to_string()
}

fn items_run(server: &MockServer, args: &[&str]) -> (i32, String, String) {
    let mut cmd = pinrail();
    cmd.env_remove("PINRAIL_JSON")
        .args(args)
        .current_dir(std::env::temp_dir())
        .env("PINRAIL_URL", &server.url)
        .env("CLAUDECODE", "1")
        .env("CLAUDE_CODE_SESSION_ID", "c-1");
    let out = cmd.output().unwrap();
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    )
}

#[test]
fn items_add_sends_the_item_signed_and_prints_its_key() {
    let (server, sent) = items_server(|_, _| {
        (
            201,
            work_item("PIN-7", "Load themes", serde_json::json!({})),
        )
    });
    let (code, out, err) = items_run(
        &server,
        &[
            "items",
            "add",
            "Load themes",
            "--body",
            "Read the files.",
            "--parent",
            "PIN-1",
            "--depends-on",
            "PIN-2,PIN-3",
            "--link",
            "https://x/9",
            "--repo",
            "forgeplane/pinrail",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(out, "Added PIN-7 Load themes.\n");
    let sent = sent.lock().unwrap();
    assert_eq!(sent[0].0, "POST");
    assert_eq!(sent[0].1, "/api/v1/items");
    assert_eq!(
        sent[0].2,
        serde_json::json!({
            "repo": "forgeplane/pinrail", "title": "Load themes", "body": "Read the files.",
            "parent": "PIN-1", "depends_on": ["PIN-2", "PIN-3"], "link": "https://x/9",
            "by": "claude-code", "session": "c-1",
        })
    );
}

#[test]
fn items_that_need_a_repository_say_so_outside_a_checkout() {
    let (server, sent) = items_server(|_, _| (500, "{}".into()));
    for args in [&["items", "add", "Orphan"][..], &["items", "next"][..]] {
        let (code, _, err) = items_run(&server, args);
        assert_eq!(code, 1, "{args:?}");
        assert!(err.contains("--repo"), "{err}");
    }
    assert!(sent.lock().unwrap().is_empty());
}

#[test]
fn items_add_lists_the_items_most_like_the_new_one() {
    let (server, sent) = items_server(|method, _| {
        let row = |key: &str, title: &str, extra| {
            serde_json::from_str::<serde_json::Value>(&work_item(key, title, extra)).unwrap()
        };
        if method == "POST" {
            return (
                201,
                work_item("PIN-7", "Load themes", serde_json::json!({})),
            );
        }
        (
            200,
            serde_json::json!({"items": [
                row("PIN-7", "Load themes", serde_json::json!({})),
                row("PIN-3", "Read theme files at start", serde_json::json!({"status": "done", "ready": false})),
                row("PIN-5", "Theme picker", serde_json::json!({})),
                row("PIN-6", "Theme colours", serde_json::json!({})),
                row("PIN-8", "Theme fonts", serde_json::json!({})),
            ]})
            .to_string(),
        )
    });
    let (code, out, err) = items_run(
        &server,
        &[
            "items",
            "add",
            "Load themes",
            "--body",
            "Read the files.",
            "--repo",
            "forgeplane/pinrail",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "Added PIN-7 Load themes.\n\n\
         Similar work items, in case one already covers it:\n\
         - PIN-3 Read theme files at start · done\n\
         - PIN-5 Theme picker · open · ready\n\
         - PIN-6 Theme colours · open · ready\n"
    );
    assert_eq!(
        sent.lock().unwrap()[1].1,
        "/api/v1/items/search?q=Load%20themes&q=Load%20themes%20Read%20the%20files.\
         &repo=forgeplane%2Fpinrail&limit=4"
    );
}

#[test]
fn items_add_with_a_file_refuses_the_options_it_does_not_use() {
    let server = MockServer::start(Box::new(|_, path, _| panic!("nothing is sent: {path}")));
    for option in [
        &["--depends-on", "PIN-3"][..],
        &["--link", "https://example.com"],
        &["--body", "text"],
        &["--body-file", "body.md"],
        &["--attach", "x.png"],
    ] {
        let mut args = vec!["items", "add", "--file", "plan.json"];
        args.extend_from_slice(option);
        let (code, _, stderr) = run(&server, &args);
        assert_eq!(code, 1, "{option:?}: {stderr}");
        assert!(stderr.contains("cannot be used with"), "{stderr}");
    }
}

#[test]
fn items_add_with_a_file_sends_the_breakdown_and_lists_each_ref_with_its_key() {
    let (server, sent) = items_server(|_, _| {
        let item = |key: &str, title: &str, extra| {
            serde_json::from_str::<serde_json::Value>(&work_item(key, title, extra)).unwrap()
        };
        (
            201,
            serde_json::json!({"items": [
                {"ref": "themes", "item": item("PIN-40", "Custom themes", serde_json::json!({}))},
                {"ref": "load", "item": item("PIN-41", "Load themes",
                    serde_json::json!({"parent": "PIN-40", "blocked_by": ["PIN-38"]}))},
            ]})
            .to_string(),
        )
    });
    let plan = std::env::temp_dir().join(format!("plan-{}.json", std::process::id()));
    std::fs::write(
        &plan,
        r#"{"items": [{"ref": "themes", "title": "Custom themes"},
                      {"ref": "load", "parent": "themes", "title": "Load themes", "depends_on": ["PIN-38"]}]}"#,
    )
    .unwrap();
    let (code, out, err) = items_run(
        &server,
        &[
            "items",
            "add",
            "--file",
            plan.to_str().unwrap(),
            "--repo",
            "forgeplane/pinrail",
            "--parent",
            "PIN-1",
        ],
    );
    std::fs::remove_file(&plan).ok();
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "Added 2 work items in forgeplane/pinrail:\n\
         - themes: PIN-40 Custom themes\n\
         - load: PIN-41 Load themes · depends on PIN-38 · part of PIN-40\n"
    );
    let body = &sent.lock().unwrap()[0].2;
    assert_eq!(body["parent"], "PIN-1");
    assert_eq!(
        body["items"][1]["depends_on"],
        serde_json::json!(["PIN-38"])
    );
}

#[test]
fn items_list_asks_for_the_states_and_prints_a_line_each() {
    let (server, sent) = items_server(|_, _| {
        let row = |key: &str, title: &str, extra| {
            serde_json::from_str::<serde_json::Value>(&work_item(key, title, extra)).unwrap()
        };
        (
            200,
            serde_json::json!({"items": [
                row("PIN-1", "Ready one", serde_json::json!({})),
                row("PIN-2", "Waiting", serde_json::json!({"ready": false, "blocked_by": ["PIN-1"], "parent": "PIN-9"})),
                row("PIN-3", "Going", serde_json::json!({"ready": false, "status": "in_progress",
                    "claim": {"agent": "codex", "session": "x"}, "sub_items": {"total": 3, "closed": 1}})),
            ]})
            .to_string(),
        )
    });
    let (code, out, err) = items_run(
        &server,
        &[
            "items",
            "list",
            "--ready",
            "--blocked",
            "--search",
            "theme",
            "--repo",
            "forgeplane/pinrail",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "- PIN-1 Ready one · open · ready\n\
         - PIN-2 Waiting · open · blocked by PIN-1 · part of PIN-9\n\
         - PIN-3 Going · in progress by codex · 1 of 3 sub-items closed\n"
    );
    assert_eq!(
        sent.lock().unwrap()[0].1,
        "/api/v1/items?status=ready%2Cblocked&repo=forgeplane%2Fpinrail&q=theme"
    );
    // nothing to list says so
    let (server, _) = items_server(|_, _| (200, r#"{"items": []}"#.into()));
    let (_, out, _) = items_run(&server, &["items", "list"]);
    assert_eq!(out, "No work items match.\n");
}

#[test]
fn items_search_sends_each_phrasing_and_prints_where_each_item_matched() {
    let (server, sent) = items_server(|_, _| {
        let row = |key: &str, title: &str, extra| {
            serde_json::from_str::<serde_json::Value>(&work_item(key, title, extra)).unwrap()
        };
        (
            200,
            serde_json::json!({"items": [
                row("PIN-7", "Slow session page", serde_json::json!({"status": "done", "ready": false,
                    "matched": "title", "snippet": "[Slow] [session] page"})),
                row("PIN-3", "Rename the file", serde_json::json!({
                    "matched": "comment", "snippet": "…the thread takes long to [open]…"})),
                row("PIN-9", "Named by its key", serde_json::json!({"matched": "key", "snippet": null})),
            ]})
            .to_string(),
        )
    });
    let (code, out, err) = items_run(
        &server,
        &[
            "items",
            "search",
            "slow session",
            "thread takes long to open",
            "--status",
            "open,done",
            "--limit",
            "5",
            "--repo",
            "forgeplane/pinrail",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "- PIN-7 Slow session page · done\n  title: [Slow] [session] page\n\
         - PIN-3 Rename the file · open · ready\n  comment: …the thread takes long to [open]…\n\
         - PIN-9 Named by its key · open · ready\n"
    );
    assert_eq!(
        sent.lock().unwrap()[0].1,
        "/api/v1/items/search?q=slow%20session&q=thread%20takes%20long%20to%20open\
         &status=open%2Cdone&repo=forgeplane%2Fpinrail&limit=5"
    );
    let (server, _) = items_server(|_, _| (200, r#"{"items": []}"#.into()));
    let (_, out, _) = items_run(&server, &["items", "search", "nothing"]);
    assert_eq!(out, "No work items match.\n");
}

#[test]
fn items_next_claims_and_prints_the_item_with_what_its_session_now_holds() {
    let (server, sent) = items_server(|_, path| {
        if path.starts_with("/api/v1/items/next") {
            let item = work_item(
                "PIN-42",
                "Load themes",
                serde_json::json!({"status": "in_progress", "claim": {"agent": "claude-code", "session": "ses_01JQ", "agent_session": "c-1"},
                                   "body": "Read the theme files.", "ready": false}),
            );
            (200, format!(r#"{{"item": {item}}}"#))
        } else {
            (404, "{}".into())
        }
    });
    let (code, out, err) = items_run(
        &server,
        &["items", "next", "--claim", "--repo", "forgeplane/pinrail"],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "PIN-42 Load themes\n\
         in progress · claimed by claude-code (session c-1) · forgeplane/pinrail\n\
         \n## Description\nRead the theme files.\n\
         \nYou hold PIN-42 now: the reviews and questions you send belong to it until you mark it done or release it.\n"
    );
    assert_eq!(
        sent.lock().unwrap()[0].2,
        serde_json::json!({"repo": "forgeplane/pinrail", "claim": true, "by": "claude-code", "session": "c-1"})
    );
    let (server, _) = items_server(|_, _| (200, r#"{"item": null}"#.into()));
    let (code, out, _) = items_run(&server, &["items", "next", "--repo", "forgeplane/pinrail"]);
    assert_eq!(code, 0);
    assert_eq!(out, "No work item is ready in forgeplane/pinrail.\n");
}

#[test]
fn items_show_prints_what_an_agent_needs_including_a_dependencys_closing_comment() {
    let (server, _) = items_server(|_, path| {
        if path.starts_with("/api/v1/items/w_PIN-41") {
            let closed = work_item(
                "PIN-41",
                "Theme file format",
                serde_json::json!({"status": "done", "timeline": [
                    {"type": "event", "kind": "status", "actor": "codex", "at": "2026-11-05T10:00:00Z",
                     "attrs": {"from": "in_progress", "to": "done"}},
                    {"type": "comment", "author": "codex", "body": "TOML with a [colors] table.",
                     "created_at": "2026-11-05T10:00:00Z"},
                ]}),
            );
            return (200, closed);
        }
        if path.starts_with("/api/v1/items/PIN-40") {
            return (
                200,
                work_item(
                    "PIN-40",
                    "Custom themes",
                    serde_json::json!({"sub_items": {"total": 3, "closed": 1}}),
                ),
            );
        }
        (
            200,
            work_item(
                "PIN-42",
                "Load themes",
                serde_json::json!({
                    "parent": "PIN-40", "ancestors": [{"key": "PIN-40", "title": "Custom themes"}],
                    "body": "Read the theme files.",
                    "depends_on": [{"id": "w_PIN-41", "key": "PIN-41", "title": "Theme file format", "status": "done"},
                                   {"id": "w_PIN-37", "key": "PIN-37", "title": "Old schema", "status": "cancelled"}],
                    "blocks": [{"id": "w_PIN-43", "key": "PIN-43", "title": "Picker", "status": "open"}],
                    "reviews": [{"id": "r_9", "title": "Theme loader", "plugin": "code-review", "kind": "review", "status": "pending"}],
                    "timeline": [{"type": "comment", "id": "c_1", "author": "person", "body": "Prefer a watcher.",
                                  "created_at": "2026-11-05T11:00:00Z"},
                                 {"type": "comment", "id": "c_2", "author": "claude-code", "body": "Watching `themes/`.",
                                  "created_at": "2026-11-05T12:00:00Z", "edited_at": "2026-11-05T12:05:00Z"}],
                    "sessions": [{"agent": "claude-code", "session": "c-1", "status": "Running the tests"}],
                }),
            ),
        )
    });
    let (code, out, err) = items_run(&server, &["items", "show", "PIN-42"]);
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "PIN-42 Load themes\n\
         open · ready · forgeplane/pinrail\n\
         part of PIN-40 Custom themes (1 of 3 done)\n\
         \n## Description\nRead the theme files.\n\
         \n## Depends on\n\
         - PIN-41 Theme file format, done by codex: \"TOML with a [colors] table.\"\n\
         - PIN-37 Old schema, cancelled: the work it was to do will not happen\n\
         \n## Blocks\n- PIN-43 Picker, open\n\
         \n## Reviews\n- r_9 \"Theme loader\" (code-review), pending\n\
         \n## Comments\n- the person, 2026-11-05 [c_1]: Prefer a watcher.\n\
         - claude-code, 2026-11-05 [c_2, edited]: Watching `themes/`.\n\
         \n## Sessions\n- claude-code c-1: \"Running the tests\"\n"
    );
}

#[test]
fn items_show_prints_several_items_one_after_another() {
    let (server, _) = items_server(|_, path| {
        let (key, title, body) = if path.starts_with("/api/v1/items/PIN-1") {
            ("PIN-1", "Load themes", "Read the theme files.")
        } else {
            ("PIN-2", "Pick a theme", "A picker in Settings.")
        };
        (
            200,
            work_item(key, title, serde_json::json!({ "body": body })),
        )
    });
    let (code, out, err) = items_run(&server, &["items", "show", "PIN-1", "PIN-2"]);
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "PIN-1 Load themes\n\
         open · ready · forgeplane/pinrail\n\
         \n## Description\nRead the theme files.\n\
         \n---\n\n\
         PIN-2 Pick a theme\n\
         open · ready · forgeplane/pinrail\n\
         \n## Description\nA picker in Settings.\n"
    );
    // as JSON, a list of them
    let (code, out, _) = items_run(&server, &["--json", "items", "show", "PIN-1", "PIN-2"]);
    assert_eq!(code, 0);
    let items: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(items[0]["key"], "PIN-1");
    assert_eq!(items[1]["key"], "PIN-2");
    // one item stays one object
    let (_, out, _) = items_run(&server, &["--json", "items", "show", "PIN-1"]);
    let item: serde_json::Value = serde_json::from_str(&out).unwrap();
    assert_eq!(item["key"], "PIN-1");
}

#[test]
fn items_show_brief_prints_what_the_item_asks_and_nothing_else() {
    let (server, _) = items_server(|_, _| {
        (
            200,
            work_item(
                "PIN-42",
                "Load themes",
                serde_json::json!({
                    "body": "Read the theme files.",
                    "depends_on": [{"id": "w_PIN-41", "key": "PIN-41", "title": "Format", "status": "open"}],
                    "reviews": [{"id": "r_9", "title": "Loader", "plugin": "code-review", "kind": "review", "status": "pending"}],
                    "timeline": [{"type": "comment", "author": "person", "body": "Prefer a watcher.",
                                  "created_at": "2026-11-05T11:00:00Z"}],
                    "sessions": [{"agent": "claude-code", "session": "c-1", "status": "Running the tests"}],
                }),
            ),
        )
    });
    let (code, out, err) = items_run(&server, &["items", "show", "--brief", "PIN-42"]);
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "PIN-42 Load themes\n\
         open · ready · forgeplane/pinrail\n\
         \n## Description\nRead the theme files.\n"
    );
}

#[test]
fn items_list_shows_an_items_sub_items_as_a_tree() {
    let listed = serde_json::json!({"items": [
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-1", "Runtime",
            serde_json::json!({"ready": false, "sub_items": {"total": 3, "closed": 1}}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-2", "Messages",
            serde_json::json!({"parent": "PIN-1", "ready": false, "sub_items": {"total": 1, "closed": 1}}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-5", "Queue",
            serde_json::json!({"parent": "PIN-2", "status": "done", "ready": false}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-3", "Resume",
            serde_json::json!({"parent": "PIN-1", "status": "done", "ready": false, "sub_items": {"total": 1, "closed": 0}}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-4", "Banner",
            serde_json::json!({"parent": "PIN-3"}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-6", "Polish",
            serde_json::json!({"parent": "PIN-1", "ready": false, "blocked_by": ["PIN-2"]}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-9", "Elsewhere", serde_json::json!({}))).unwrap(),
    ]})
    .to_string();
    let root = work_item(
        "PIN-1",
        "Runtime",
        serde_json::json!({"ready": false, "sub_items": {"total": 3, "closed": 1}}),
    );
    let (server, sent) = items_server(move |_, path| {
        if path.starts_with("/api/v1/items/PIN-1") {
            (200, root.clone())
        } else {
            (200, listed.clone())
        }
    });
    let (code, out, err) = items_run(&server, &["items", "list", "--parent", "PIN-1", "--tree"]);
    assert_eq!(code, 0, "{err}");
    // what is open at every depth, and the closed items above it
    assert_eq!(
        out,
        "PIN-1 Runtime · open · 1 of 3 sub-items closed\n\
         - PIN-2 Messages · open · 1 of 1 sub-items closed\n\
         - PIN-3 Resume · done · 0 of 1 sub-items closed\n\
         \x20 - PIN-4 Banner · open · ready\n\
         - PIN-6 Polish · open · blocked by PIN-2\n"
    );
    // it reads every item of every status, without their bodies
    assert!(
        sent.lock().unwrap()[1].1.contains("fields=summary"),
        "{:?}",
        sent.lock().unwrap()
    );
    // the filters keep what they match and the items above it
    let (code, out, _) = items_run(
        &server,
        &["items", "list", "--parent", "PIN-1", "--tree", "--ready"],
    );
    assert_eq!(code, 0);
    assert_eq!(
        out,
        "PIN-1 Runtime · open · 1 of 3 sub-items closed\n\
         - PIN-3 Resume · done · 0 of 1 sub-items closed\n\
         \x20 - PIN-4 Banner · open · ready\n"
    );
}

#[test]
fn items_list_tree_keeps_the_items_above_a_search_match() {
    let item = |key: &str, title: &str, extra: serde_json::Value| {
        serde_json::from_str::<serde_json::Value>(&work_item(key, title, extra)).unwrap()
    };
    let all = serde_json::json!({"items": [
        item("PIN-1", "Runtime", serde_json::json!({"ready": false})),
        item("PIN-2", "Messages", serde_json::json!({"parent": "PIN-1", "ready": false})),
        item("PIN-5", "Queue the retries", serde_json::json!({"parent": "PIN-2"})),
        item("PIN-6", "Polish", serde_json::json!({"parent": "PIN-1"})),
    ]})
    .to_string();
    // the core matches the words: only the grandchild has them
    let matched = serde_json::json!({"items": [
        item("PIN-5", "Queue the retries", serde_json::json!({"parent": "PIN-2"})),
    ]})
    .to_string();
    let root = work_item("PIN-1", "Runtime", serde_json::json!({"ready": false}));
    let (server, _) = items_server(move |_, path| {
        if path.starts_with("/api/v1/items/PIN-1") {
            (200, root.clone())
        } else if path.contains("q=") {
            (200, matched.clone())
        } else {
            (200, all.clone())
        }
    });
    let (code, out, err) = items_run(
        &server,
        &[
            "items", "list", "--parent", "PIN-1", "--tree", "--search", "retries",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "PIN-1 Runtime · open\n\
         - PIN-2 Messages · open\n\
         \x20 - PIN-5 Queue the retries · open · ready\n"
    );
}

#[test]
fn items_list_shows_every_item_as_a_tree_without_a_parent() {
    let listed = serde_json::json!({"items": [
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-1", "Runtime",
            serde_json::json!({"ready": false, "sub_items": {"total": 2, "closed": 1}}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-2", "Messages",
            serde_json::json!({"parent": "PIN-1"}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-3", "Resume",
            serde_json::json!({"parent": "PIN-1", "status": "done", "ready": false}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-7", "Done long ago",
            serde_json::json!({"status": "done", "ready": false}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-8", "Under an item of another project",
            serde_json::json!({"parent": "WEB-4"}))).unwrap(),
        serde_json::from_str::<serde_json::Value>(&work_item("PIN-9", "Elsewhere", serde_json::json!({}))).unwrap(),
    ]})
    .to_string();
    let (server, sent) = items_server(move |_, _| (200, listed.clone()));
    let (code, out, err) = items_run(&server, &["items", "list", "--tree"]);
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "- PIN-1 Runtime · open · 1 of 2 sub-items closed\n\
         \x20 - PIN-2 Messages · open · ready\n\
         - PIN-8 Under an item of another project · open · ready\n\
         - PIN-9 Elsewhere · open · ready\n"
    );
    // one request, for every item of every status
    let sent = sent.lock().unwrap();
    assert_eq!(sent.len(), 1, "{sent:?}");
    assert!(sent[0].1.contains("fields=summary"), "{sent:?}");
}

#[test]
fn items_edit_turns_each_flag_into_the_change() {
    let (server, sent) = items_server(|_, _| {
        let item = work_item("PIN-5", "Renamed", serde_json::json!({}));
        (
            200,
            format!(r#"{{"item": {item}, "now_ready": [], "parent_left_open": null}}"#),
        )
    });
    let (code, out, err) = items_run(
        &server,
        &[
            "items",
            "edit",
            "5",
            "--repo",
            "forgeplane/pinrail",
            "--title",
            "Renamed",
            "--status",
            "open",
            "--claim",
            "--take",
            "--no-parent",
            "--depends-on",
            "PIN-1",
            "--no-depends-on",
            "PIN-2",
            "--no-link",
            "--move-to",
            "acme/api",
            "--detach",
            "old.png",
            "--comment",
            "Moved",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(out, "Changed PIN-5 Renamed.\n");
    let sent = sent.lock().unwrap();
    assert_eq!(sent[0].0, "PATCH");
    // a number alone is looked up in the repository
    assert_eq!(sent[0].1, "/api/v1/items/5?repo=forgeplane%2Fpinrail");
    assert_eq!(
        sent[0].2,
        serde_json::json!({
            "title": "Renamed", "status": "open", "claim": "take", "parent": null,
            "depends_on": ["PIN-1"], "no_depends_on": ["PIN-2"], "link": null,
            "repo": "acme/api", "detach": ["old.png"], "comment": "Moved",
            "by": "claude-code", "session": "c-1",
        })
    );
    drop(sent);
    // with nothing to change, it says what it takes
    let (code, _, err) = items_run(&server, &["items", "edit", "PIN-5"]);
    assert_eq!(code, 1);
    assert!(err.contains("--title"), "{err}");
    let (code, _, _) = items_run(&server, &["items", "edit", "PIN-5", "--release", "--claim"]);
    assert_eq!(code, 1);
}

#[test]
fn items_claim_and_cancel_change_the_claim_and_the_status() {
    let (server, sent) = items_server(|_, _| {
        let item = work_item("PIN-5", "Loader", serde_json::json!({}));
        (200, format!(r#"{{"item": {item}, "now_ready": []}}"#))
    });
    let (code, out, err) = items_run(&server, &["items", "claim", "PIN-5"]);
    assert_eq!(code, 0, "{err}");
    assert_eq!(out, "Claimed PIN-5 Loader.\n");
    let (code, _, err) = items_run(&server, &["items", "claim", "PIN-5", "--take"]);
    assert_eq!(code, 0, "{err}");
    let (code, out, err) = items_run(
        &server,
        &[
            "items",
            "cancel",
            "PIN-5",
            "--comment",
            "A duplicate of PIN-4",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(out, "Cancelled PIN-5 Loader.\n");
    let sent = sent.lock().unwrap();
    let bodies: Vec<_> = sent
        .iter()
        .map(|(m, p, b)| (m.as_str(), p.as_str(), b))
        .collect();
    let signed = |mut body: serde_json::Value| {
        body["by"] = "claude-code".into();
        body["session"] = "c-1".into();
        body
    };
    assert_eq!(
        bodies,
        [
            (
                "PATCH",
                "/api/v1/items/PIN-5",
                &signed(serde_json::json!({"claim": "claim"}))
            ),
            (
                "PATCH",
                "/api/v1/items/PIN-5",
                &signed(serde_json::json!({"claim": "take"}))
            ),
            (
                "PATCH",
                "/api/v1/items/PIN-5",
                &signed(
                    serde_json::json!({"status": "cancelled", "comment": "A duplicate of PIN-4"})
                )
            ),
        ]
    );
}

#[test]
fn items_comment_sends_the_text_given_or_read_from_a_file() {
    let (server, sent) = items_server(|_, _| (201, r#"{"id": "c_1", "body": "x"}"#.into()));
    let (code, out, err) = items_run(&server, &["items", "comment", "PIN-5", "Prefer a watcher."]);
    assert_eq!(code, 0, "{err}");
    assert_eq!(out, "Commented on PIN-5.\n");
    let file = std::env::temp_dir().join(format!("comment-{}.md", std::process::id()));
    std::fs::write(&file, "From a file.").unwrap();
    items_run(
        &server,
        &[
            "items",
            "comment",
            "PIN-5",
            "--file",
            file.to_str().unwrap(),
        ],
    );
    std::fs::remove_file(&file).ok();
    let sent = sent.lock().unwrap();
    assert_eq!(sent[0].1, "/api/v1/items/PIN-5/comments");
    assert_eq!(sent[0].2["body"], "Prefer a watcher.");
    assert_eq!(sent[1].2["body"], "From a file.");
}

#[test]
fn items_comment_edit_changes_the_text_of_a_comment() {
    let (server, sent) = items_server(|_, _| (200, r#"{"id": "c_1", "body": "x"}"#.into()));
    let (code, out, err) = items_run(
        &server,
        &[
            "items",
            "comment",
            "PIN-5",
            "--edit",
            "c_1",
            "Use `notify`.",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(out, "Edited comment c_1 on PIN-5.\n");
    let sent = sent.lock().unwrap();
    assert_eq!(sent[0].0, "PATCH");
    assert_eq!(sent[0].1, "/api/v1/items/PIN-5/comments/c_1");
    assert_eq!(sent[0].2["body"], "Use `notify`.");
}

#[test]
fn items_read_the_description_from_a_file_or_stdin_and_upload_the_files_they_attach() {
    let shot = sha256("png bytes");
    let sent = Arc::new(Mutex::new(Vec::<(String, String, String)>::new()));
    let seen = sent.clone();
    let uploaded = shot.clone();
    let server = MockServer::start(Box::new(move |method, path, body| {
        seen.lock()
            .unwrap()
            .push((method.into(), path.into(), body.into()));
        match method {
            "HEAD" => (404, String::new()),
            "PUT" => (201, format!(r#"{{"sha256":"{uploaded}","size":9}}"#)),
            "POST" if path.ends_with("/comments") => (201, r#"{"id": "c_1", "body": "x"}"#.into()),
            _ => (
                if method == "POST" { 201 } else { 200 },
                work_item("PIN-7", "Load themes", serde_json::json!({})),
            ),
        }
    }));
    let dir = tempdir();
    std::fs::write(dir.join("shot.png"), "png bytes").unwrap();
    std::fs::write(dir.join("body.md"), "From a file.").unwrap();
    let attach = format!("{}=screen.png", dir.join("shot.png").display());
    let items = |args: &[&str], stdin: &str| {
        let mut child = pinrail()
            .env_remove("PINRAIL_JSON")
            .args(args)
            .args(["--repo", "forgeplane/pinrail"])
            .current_dir(std::env::temp_dir())
            .env("PINRAIL_URL", &server.url)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        std::io::Write::write_all(&mut child.stdin.take().unwrap(), stdin.as_bytes()).unwrap();
        let out = child.wait_with_output().unwrap();
        assert_eq!(
            out.status.code(),
            Some(0),
            "{args:?}: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    items(
        &[
            "items",
            "add",
            "Load themes",
            "--body-file",
            "-",
            "--attach",
            &attach,
        ],
        "From stdin.",
    );
    items(
        &[
            "items",
            "edit",
            "PIN-7",
            "--body-file",
            dir.join("body.md").to_str().unwrap(),
            "--attach",
            &attach,
        ],
        "",
    );
    items(
        &[
            "items",
            "comment",
            "PIN-7",
            "See the screen.",
            "--attach",
            &attach,
        ],
        "",
    );

    let sent = sent.lock().unwrap();
    let requests: Vec<String> = sent
        .iter()
        .map(|(m, p, _)| format!("{m} {}", p.replace(&shot, "{shot}")))
        .collect();
    let file = "/api/v1/attachments/{shot}";
    assert_eq!(
        requests,
        [
            format!("HEAD {file}"),
            format!("PUT {file}"),
            "POST /api/v1/items".to_string(),
            // the items like the new one
            "GET /api/v1/items/search?q=Load%20themes&q=Load%20themes%20From%20stdin.\
             &repo=forgeplane%2Fpinrail&limit=4"
                .to_string(),
            format!("HEAD {file}"),
            format!("PUT {file}"),
            "PATCH /api/v1/items/PIN-7?repo=forgeplane%2Fpinrail".to_string(),
            format!("HEAD {file}"),
            format!("PUT {file}"),
            "POST /api/v1/items/PIN-7/comments?repo=forgeplane%2Fpinrail".to_string(),
        ]
    );
    assert_eq!(sent[1].2, "png bytes", "the file's bytes, as they are");
    let declared = serde_json::json!({
        "screen.png": { "sha256": shot, "size": 9, "media_type": "image/png" },
    });
    for (at, body) in [
        (2, "From stdin."),
        (6, "From a file."),
        (9, "See the screen."),
    ] {
        let request: serde_json::Value = serde_json::from_str(&sent[at].2).unwrap();
        assert_eq!(request["body"], body, "{}", requests[at]);
        assert_eq!(request["attachments"], declared, "{}", requests[at]);
    }
}

#[test]
fn items_done_prints_what_became_ready_and_the_parents_closed_or_left_open() {
    let (server, sent) = items_server(|_, _| {
        let item = work_item(
            "PIN-42",
            "Load themes",
            serde_json::json!({"status": "done"}),
        );
        (
            200,
            format!(
                r#"{{"item": {item}, "now_ready": [{{"key": "PIN-43", "title": "Theme picker"}}],
                    "parents_closed": [{{"key": "PIN-41", "title": "Theme files"}}],
                    "parent_left_open": {{"key": "PIN-40", "title": "Custom themes"}}}}"#
            ),
        )
    });
    let (code, out, err) = items_run(
        &server,
        &[
            "items",
            "done",
            "PIN-42",
            "--comment",
            "In core/src/themes.rs",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "Done: PIN-42 Load themes.\n\
         Now ready: PIN-43 Theme picker\n\
         PIN-41 Theme files is done too: none of its sub-items is open now.\n\
         PIN-40 Custom themes has no open sub-item left but stays open: mark it done when its work is complete.\n"
    );
    let sent = sent.lock().unwrap();
    assert_eq!(sent[0].1, "/api/v1/items/PIN-42/done");
    assert_eq!(sent[0].2["comment"], "In core/src/themes.rs");
}

#[test]
fn items_done_refused_while_a_review_waits_exits_2_and_says_to_wait() {
    let (server, _) = items_server(|_, _| {
        (
            409,
            r#"{"error": "conflict", "message": "PIN-42 is not done: \"Theme loader\" (r_9) still waits on the person", "violations": []}"#.into(),
        )
    });
    let (code, out, err) = items_run(&server, &["items", "done", "PIN-42"]);
    assert_eq!(code, 2);
    assert!(out.is_empty());
    assert_eq!(
        err,
        "pinrail: refused: PIN-42 is not done: \"Theme loader\" (r_9) still waits on the person\n\
         Wait for each one with pinrail wait <id>, then mark the item done.\n"
    );
}

#[test]
fn submit_ask_and_list_name_work_items() {
    let (server, sent) = items_server(|method, _| {
        if method == "GET" {
            (
                200,
                r#"{"reviews": [], "total": 0, "has_more": false, "next_cursor": null}"#.into(),
            )
        } else {
            (201, review("pending"))
        }
    });
    let run = |args: &[&str]| {
        let (code, _, err) = items_run(&server, args);
        assert_eq!(code, 0, "{args:?} {err}");
    };
    run(&["submit", "list", "--title", "t", "--item", "PIN-4"]);
    run(&[
        "submit", "list", "--title", "t", "--item", "PIN-4", "--item", "5",
    ]);
    run(&["submit", "list", "--title", "t"]);
    // ask then waits for the answers, which this server does not give
    items_run(
        &server,
        &["ask", "Watch or poll?", "--item", "PIN-4", "--timeout", "1"],
    );
    run(&["list", "--item", "PIN-4", "--all"]);
    // for none of the items the session holds
    run(&["submit", "list", "--title", "t", "--no-item"]);
    items_run(
        &server,
        &[
            "ask",
            "Keep agent-docs in git?",
            "--no-item",
            "--timeout",
            "1",
        ],
    );
    let sent = sent.lock().unwrap();
    let posted: Vec<&serde_json::Value> = sent
        .iter()
        .filter(|(m, p, _)| m == "POST" && p == "/api/v1/reviews")
        .map(|(_, _, b)| b)
        .collect();
    assert_eq!(posted[0]["items"], serde_json::json!(["PIN-4"]));
    assert_eq!(posted[1]["items"], serde_json::json!(["PIN-4", "5"]));
    // left out, the app gives the items the session holds
    assert!(!posted[2].as_object().unwrap().contains_key("items"));
    assert_eq!(posted[3]["kind"], "question");
    assert_eq!(posted[3]["items"], serde_json::json!(["PIN-4"]));
    assert_eq!(posted[4]["items"], serde_json::json!([]));
    assert_eq!(posted[5]["kind"], "question");
    assert_eq!(posted[5]["items"], serde_json::json!([]));
    let listed = sent
        .iter()
        .find(|(m, p, _)| m == "GET" && p.starts_with("/api/v1/reviews?"))
        .unwrap();
    assert!(listed.1.contains("item=PIN-4"), "{}", listed.1);
}

#[test]
fn submit_and_ask_say_which_work_items_a_review_went_under() {
    let answering = |items: &'static str| {
        items_server(move |_, _| {
            (
                201,
                format!(
                    r#"{{"id":"r_1","plugin":"list","title":"t","status":"pending","decision":null,"payload":{{}},"items":{items}}}"#
                ),
            )
        })
    };
    let (none, _) = answering("[]");
    let (_, _, err) = items_run(&none, &["submit", "list", "--title", "t"]);
    assert_eq!(err, "pinrail: review r_1 submitted for no work item\n");
    let (server, _) = answering(
        r#"[{"id":"w1","key":"PIN-35","title":"a"},{"id":"w2","key":"PIN-36","title":"b"}]"#,
    );
    let (code, _, err) = items_run(&server, &["submit", "list", "--title", "t"]);
    assert_eq!(code, 0, "{err}");
    assert_eq!(err, "pinrail: review r_1 submitted for PIN-35, PIN-36\n");
    let (_, _, err) = items_run(&server, &["ask", "Watch or poll?", "--timeout", "1"]);
    assert!(
        err.starts_with(
            "pinrail: review r_1 submitted for PIN-35, PIN-36; waiting for the answers\n"
        ),
        "{err}"
    );
}

#[test]
fn items_edit_says_which_sub_items_were_cancelled_with_the_item() {
    let (server, _) = items_server(|_, _| {
        let item = work_item(
            "PIN-1",
            "Release",
            serde_json::json!({"status": "cancelled"}),
        );
        (
            200,
            format!(
                r#"{{"item": {item}, "now_ready": [], "parent_left_open": null,
                    "cancelled_with": [{{"key": "PIN-2", "title": "Notes"}}, {{"key": "PIN-3", "title": "Tag"}}]}}"#
            ),
        )
    });
    let (code, out, err) = items_run(
        &server,
        &[
            "items",
            "edit",
            "PIN-1",
            "--status",
            "cancelled",
            "--comment",
            "Not this release",
        ],
    );
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        out,
        "Changed PIN-1 Release.\nCancelled with it: PIN-2 Notes\nCancelled with it: PIN-3 Tag\n"
    );
}

#[test]
fn a_closed_output_pipe_stops_pinrail_quietly() {
    // the reader is gone before pinrail writes, as when it is piped into a
    // command that exits at once
    let mut child = pinrail()
        .arg("docs")
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    drop(child.stdout.take());
    let out = child.wait_with_output().unwrap();
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(!stderr.contains("panicked"), "{stderr}");
    assert!(stderr.is_empty(), "{stderr}");
    // ended by the signal, as cat or grep is, and not with a panic's 101
    assert_ne!(out.status.code(), Some(101));
}

#[test]
fn items_list_queued_asks_for_the_queue_and_show_names_the_place() {
    let (server, sent) = items_server(|_, path| {
        if path.starts_with("/api/v1/items?") {
            let first = work_item("PIN-4", "Theme picker", serde_json::json!({"queue": 1}));
            (200, format!(r#"{{"items": [{first}]}}"#))
        } else {
            (
                200,
                work_item("PIN-4", "Theme picker", serde_json::json!({"queue": 2})),
            )
        }
    });
    let (code, out, err) = items_run(&server, &["items", "list", "--queued"]);
    assert_eq!(code, 0, "{err}");
    assert!(out.contains("queued 1st"), "{out}");
    let sent = sent.lock().unwrap();
    assert!(sent[0].1.contains("queued=true"), "{}", sent[0].1);
    drop(sent);
    let (code, out, err) = items_run(&server, &["items", "show", "PIN-4"]);
    assert_eq!(code, 0, "{err}");
    assert!(out.contains("queued 2nd"), "{out}");
}

#[test]
fn ask_sends_the_reply_it_suggests() {
    let (server, sent) = asked(questions(
        "decided",
        serde_json::json!([]),
        serde_json::json!([]),
    ));
    let (code, _, stderr) = run(
        &server,
        &[
            "ask",
            "Does it work?",
            "--yes-no",
            "--suggest-reply",
            "Yes, commit it and go on to PIN-55",
        ],
    );
    assert_eq!(code, 0, "{stderr}");
    let body = sent.lock().unwrap()[0].clone();
    assert_eq!(
        body["payload"]["suggested_reply"],
        "Yes, commit it and go on to PIN-55"
    );
}

#[test]
fn items_show_saves_the_items_files_and_prints_where_they_are() {
    use sha2::{Digest, Sha256};
    let sha = |text: &str| format!("{:x}", Sha256::digest(text.as_bytes()));
    let (screenshot, log) = ("the screenshot", "the run log");
    let item = work_item(
        "PIN-7",
        "Lighter titles",
        serde_json::json!({
            "body": "![image.png](attachment:image.png)",
            "files": [{"name": "image.png", "sha256": sha(screenshot), "size": screenshot.len(), "media_type": "image/png"}],
            "timeline": [{
                "type": "comment", "author": "person", "created_at": "2026-11-10T10:00:00Z", "body": "The log of the run",
                "files": [{"name": "run.log", "sha256": sha(log), "size": log.len(), "media_type": "text/plain"}]
            }],
        }),
    );
    let (server, sent) = items_server(move |_, path| match path {
        "/api/v1/items/w_PIN-7/files/image.png" => (200, screenshot.into()),
        "/api/v1/items/w_PIN-7/files/run.log" => (200, log.into()),
        _ => (200, item.clone()),
    });
    let tmp = std::env::temp_dir().join(format!("pinrail-show-files-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let show = || {
        let out = pinrail()
            .env_remove("PINRAIL_JSON")
            .args(["items", "show", "PIN-7"])
            .env("PINRAIL_URL", &server.url)
            // the temporary folder: TMPDIR on Unix, TMP and TEMP on Windows
            .env("TMPDIR", &tmp)
            .env("TMP", &tmp)
            .env("TEMP", &tmp)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).to_string()
    };

    let out = show();
    // a folder of this user's on Unix, where the temporary folder may be shared
    #[cfg(unix)]
    let dir = tmp
        .join(format!(
            "pinrail-{}",
            std::os::unix::fs::MetadataExt::uid(&std::fs::metadata(&tmp).unwrap())
        ))
        .join("items")
        .join("PIN-7");
    #[cfg(not(unix))]
    let dir = tmp.join("pinrail").join("items").join("PIN-7");
    let image = dir.join("image.png");
    let run_log = dir.join("run.log");
    assert!(
        out.contains(&format!(
            "- image.png ({} bytes): {}",
            screenshot.len(),
            image.display()
        )),
        "{out}"
    );
    assert!(
        out.contains(&format!(
            "run.log ({} bytes): {}",
            log.len(),
            run_log.display()
        )),
        "{out}"
    );
    assert_eq!(std::fs::read_to_string(&image).unwrap(), screenshot);
    assert_eq!(std::fs::read_to_string(&run_log).unwrap(), log);

    // a file already saved with the same content is not fetched again
    let fetched = |sent: &Recorded| {
        sent.lock()
            .unwrap()
            .iter()
            .filter(|(_, p, _)| p.contains("/files/"))
            .count()
    };
    assert_eq!(fetched(&sent), 2);
    show();
    assert_eq!(fetched(&sent), 2);
    std::fs::remove_dir_all(&tmp).unwrap();
}

#[test]
fn ask_sends_each_file_with_the_question_it_follows() {
    let sent = Arc::new(Mutex::new(Vec::<(String, String, String)>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |method, path, body| {
        seen.lock()
            .unwrap()
            .push((method.into(), path.into(), body.into()));
        match (method, path) {
            ("HEAD", _) => (404, String::new()),
            ("PUT", p) => (
                201,
                format!(
                    r#"{{"sha256":"{}","size":1}}"#,
                    p.rsplit('/').next().unwrap()
                ),
            ),
            ("POST", "/api/v1/reviews") => (201, review("pending")),
            // the wait, which this server never ends
            _ => (200, review("pending")),
        }
    }));
    let dir = tempdir();
    std::fs::write(dir.join("menu.png"), "menu png").unwrap();
    std::fs::write(dir.join("run.log"), "the log").unwrap();
    let (_, _, stderr) = run(
        &server,
        &[
            "ask",
            "Does the menu look right?",
            "--yes-no",
            "--context",
            "![The menu](attachment:menu.png)",
            "--attach",
            dir.join("menu.png").to_str().unwrap(),
            "--ask",
            "Why did the run fail?",
            "--attach",
            &format!("{}=failed.log", dir.join("run.log").display()),
            "--no-start",
            "--timeout",
            "1",
        ],
    );
    let sent = sent.lock().unwrap();
    let puts = sent.iter().filter(|(m, _, _)| m == "PUT").count();
    assert_eq!(puts, 2, "{stderr}");
    let (_, _, body) = sent
        .iter()
        .find(|(m, p, _)| m == "POST" && p == "/api/v1/reviews")
        .expect("the questions were sent");
    let asked: serde_json::Value = serde_json::from_str(body).unwrap();
    let questions = &asked["payload"]["questions"];
    assert_eq!(questions[0]["files"], serde_json::json!(["menu.png"]));
    assert_eq!(questions[1]["files"], serde_json::json!(["failed.log"]));
    assert_eq!(
        asked["attachments"]["menu.png"],
        serde_json::json!({ "sha256": sha256("menu png"), "size": 8, "media_type": "image/png" })
    );
    assert_eq!(
        asked["attachments"]["failed.log"]["sha256"],
        sha256("the log")
    );
}

/// The hook input of a fixture `pinrail-runtime` keeps for its parsers.
fn hook_input(agent: &str, name: &str) -> String {
    std::fs::read_to_string(format!(
        "{}/../desktop/runtime/tests/fixtures/hooks/{agent}/{name}.json",
        env!("CARGO_MANIFEST_DIR")
    ))
    .unwrap()
}

/// Runs `pinrail hook` with `input` on stdin and `env` set, answering its
/// exit code, its output and how long it took.
fn hook(args: &[&str], input: &str, env: &[(&str, &str)]) -> (i32, String, std::time::Duration) {
    let mut cmd = pinrail();
    cmd.arg("hook")
        .args(args)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (key, value) in env {
        cmd.env(key, value);
    }
    let started = std::time::Instant::now();
    let mut child = cmd.spawn().unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let out = child.wait_with_output().unwrap();
    let printed = format!(
        "{}{}",
        String::from_utf8_lossy(&out.stdout),
        String::from_utf8_lossy(&out.stderr)
    );
    (out.status.code().unwrap_or(-1), printed, started.elapsed())
}

const HOOK_SESSION: &str = "22751b4b-336a-4c33-baef-fbe1d334abab";

#[test]
fn a_hook_posts_its_report_to_the_session_and_prints_nothing() {
    let posted = Arc::new(Mutex::new(Vec::new()));
    let kept = posted.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        kept.lock().unwrap().push(body.to_string());
        (204, String::new())
    }));
    let me = std::process::id().to_string();
    let (code, printed, _) = hook(
        &["claude-code", "stop"],
        &hook_input("claude-code", "stop"),
        &[
            ("PINRAIL_URL", server.url.as_str()),
            ("CLAUDE_CODE_SESSION_ID", HOOK_SESSION),
            ("CLAUDE_PID", me.as_str()),
            ("PINRAIL_RUN_TOKEN", "t-1"),
        ],
    );
    assert_eq!((code, printed.as_str()), (0, ""));
    assert_eq!(
        server.requests(),
        [format!(
            "POST /api/v1/sessions/claude-code/{HOOK_SESSION}/reports"
        )]
    );
    let body: serde_json::Value = serde_json::from_str(&posted.lock().unwrap()[0]).unwrap();
    assert_eq!(
        (body["event"].as_str(), body["end"].as_str()),
        (Some("turn_ended"), Some("done"))
    );
    assert!(
        body["detail"]["reply"]
            .as_str()
            .unwrap()
            .starts_with("Done.")
    );
    assert_eq!(body["process"]["pid"], std::process::id());
    assert!(!body["process"]["started"].as_str().unwrap().is_empty());
    // the time is read first, to the microsecond
    let at = body["at"].as_str().unwrap();
    assert_eq!(at.len(), "2026-11-13T10:00:00.000000Z".len(), "{at}");
    assert_eq!(body["origin"]["folder"], "/Users/you/code/app");
}

#[test]
fn a_hook_takes_its_repository_from_the_folder_the_agent_names() {
    // agy runs its hooks in the folder of its hooks file, not the project's
    let project = tempdir();
    let git = |args: &[&str]| {
        let out = std::process::Command::new("git")
            .arg("-C")
            .arg(&*project)
            .args(args)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    git(&["init", "-q", "-b", "fix/login"]);
    git(&["remote", "add", "origin", "git@github.com:acme/api.git"]);
    let folder = project.to_str().unwrap();
    let mut input: serde_json::Value =
        serde_json::from_str(&hook_input("antigravity", "session-start")).unwrap();
    input["cwd"] = serde_json::json!(folder);
    let posted = Arc::new(Mutex::new(Vec::new()));
    let kept = posted.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        kept.lock().unwrap().push(body.to_string());
        (204, String::new())
    }));
    let (code, _, _) = hook(
        &["antigravity", "session-start"],
        &input.to_string(),
        &[
            ("PINRAIL_URL", server.url.as_str()),
            (
                "ANTIGRAVITY_CONVERSATION_ID",
                input["conversationId"].as_str().unwrap(),
            ),
        ],
    );
    assert_eq!(code, 0);
    let body: serde_json::Value = serde_json::from_str(&posted.lock().unwrap()[0]).unwrap();
    assert_eq!(body["origin"]["folder"], folder);
    assert_eq!(body["origin"]["repo"], "acme/api");
    assert_eq!(body["origin"]["ref"], "fix/login");
}

#[test]
fn a_hook_that_reports_nothing_posts_nothing() {
    let server = MockServer::start(Box::new(|_, _, _| (204, String::new())));
    let url = [
        ("PINRAIL_URL", server.url.as_str()),
        ("CLAUDE_CODE_SESSION_ID", HOOK_SESSION),
    ];
    // a subagent's hook, input that is not JSON, and an agent with no adapter
    for (args, input) in [
        (
            ["claude-code", "tool-done"],
            hook_input("claude-code", "subagent-tool-done"),
        ),
        (["claude-code", "stop"], "not json".to_string()),
        (["goose", "stop"], hook_input("claude-code", "stop")),
    ] {
        let (code, printed, _) = hook(&args, &input, &url);
        assert_eq!((code, printed.as_str()), (0, ""));
    }
    assert!(server.requests().is_empty());
}

#[test]
fn a_hook_never_starts_the_server_and_never_waits_long() {
    let dir = std::env::temp_dir().join(format!("pinrail-hook-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let marker = dir.join("started");
    let start = format!("touch '{}'", marker.display());
    let env = [
        ("CLAUDE_CODE_SESSION_ID", HOOK_SESSION),
        ("PINRAIL_SERVER_CMD", start.as_str()),
    ];
    // nothing listens
    let free = TcpListener::bind("127.0.0.1:0").unwrap();
    let nowhere = format!("http://{}", free.local_addr().unwrap());
    drop(free);
    let (code, printed, _) = hook(
        &["claude-code", "stop"],
        &hook_input("claude-code", "stop"),
        &[env[0], env[1], ("PINRAIL_URL", nowhere.as_str())],
    );
    assert_eq!((code, printed.as_str()), (0, ""));
    // and without a URL at all, as an agent runs it
    let (code, _, _) = hook(
        &["claude-code", "stop"],
        &hook_input("claude-code", "stop"),
        &env,
    );
    assert_eq!(code, 0);
    assert!(!marker.exists(), "pinrail hook started the server");

    // a server that takes the connection and never answers
    let stalled = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", stalled.local_addr().unwrap());
    let (code, printed, took) = hook(
        &["claude-code", "stop"],
        &hook_input("claude-code", "stop"),
        &[env[0], ("PINRAIL_URL", url.as_str())],
    );
    assert_eq!((code, printed.as_str()), (0, ""));
    assert!(took < std::time::Duration::from_millis(1_500), "{took:?}");
    drop(stalled);
    let _ = std::fs::remove_dir_all(&dir);
}

/// A data folder with the person token the app writes while
/// /runtime/cli_control is on.
fn data_dir_with_token(token: &str) -> TempDir {
    let dir = tempdir();
    std::fs::write(dir.0.join("person-token"), format!("{token}\n")).unwrap();
    dir
}

#[test]
fn the_commands_that_act_as_the_person_need_cli_control() {
    let server = MockServer::start(Box::new(|_, _, _| (200, "{}".into())));
    let empty = tempdir();
    for args in [
        &["start", "claude-code"][..],
        &["runs"],
        &["stop", "run_1"],
        &["output", "run_1"],
        &["host", "status"],
        &["send", "codex/ses_1", "Add the tests"],
        &["resume", "codex/ses_1"],
    ] {
        let out = pinrail()
            .args(args)
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &empty.0)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(1), "{args:?}");
        assert!(
            String::from_utf8_lossy(&out.stderr).contains("/runtime/cli_control"),
            "{args:?}"
        );
    }
    assert!(server.requests().is_empty());
}

#[test]
fn send_sends_a_message_as_the_person_and_waits_for_the_reply_to_it() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("POST", "/api/v1/sessions/codex/ses_1/messages") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(body["text"], "Add the tests\n\nThen run them.");
            (201, r#"{"id": 7, "state": "queued"}"#.into())
        }
        ("GET", p) if p.starts_with("/api/v1/sessions/codex/ses_1/wait?") => {
            assert!(p.contains("message=7"), "{p}");
            (
                200,
                r#"{"id": "ses_1", "agent": "codex", "attention": "finished"}"#.into(),
            )
        }
        ("GET", "/api/v1/sessions/codex/ses_1?parts=statuses%2Citems%2Cmessages") => {
            (200, THREAD.into())
        }
        other => panic!("unexpected {other:?}"),
    }));
    let data = data_dir_with_token("tok");
    let send = |args: &[&str], stdin: Option<&str>| {
        let mut cmd = pinrail();
        cmd.args(args)
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0);
        if stdin.is_some() {
            cmd.stdin(Stdio::piped());
        }
        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = cmd.spawn().unwrap();
        if let Some(text) = stdin {
            use std::io::Write;
            child
                .stdin
                .take()
                .unwrap()
                .write_all(text.as_bytes())
                .unwrap();
        }
        child.wait_with_output().unwrap()
    };

    let sent = send(
        &["send", "codex/ses_1", "Add the tests\n\nThen run them."],
        None,
    );
    assert_eq!(
        sent.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&sent.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&sent.stdout),
        "Sent message 7 to ses_1: waiting for the agent's next pinrail status.\n\
         To withdraw it while it waits, run: pinrail message withdraw 7\n"
    );

    let waited = send(
        &["send", "codex/ses_1", "-", "--wait"],
        Some("Add the tests\n\nThen run them.\n"),
    );
    assert_eq!(
        waited.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&waited.stderr)
    );
    let stdout = String::from_utf8_lossy(&waited.stdout);
    assert!(
        stdout.starts_with("Sent message 7 to ses_1.\n\nAmber Iron (ses_1)\n"),
        "{stdout}"
    );
    assert_eq!(server.authorizations()[..2], ["Bearer tok", "Bearer tok"]);
}

#[test]
fn an_agent_starts_sends_and_lists_runs_from_its_own_session() {
    let server = MockServer::start(Box::new(|method, path, body| {
        let parent = serde_json::json!({"agent": "claude-code", "session": "c-1"});
        match (method, path) {
            ("POST", "/api/v1/runs") => {
                let body: serde_json::Value = serde_json::from_str(body).unwrap();
                assert_eq!(body["parent"], parent);
                (
                    201,
                    r#"{"run":{"id":"run_1","agent":"codex","state":"running","folder":"/w"},
                        "session":{"agent":"codex","id":"ses_2"}}"#
                        .into(),
                )
            }
            ("POST", "/api/v1/sessions/codex/ses_2/messages") => {
                let body: serde_json::Value = serde_json::from_str(body).unwrap();
                assert_eq!(body["from"], parent);
                (201, r#"{"id": 3, "text": "Add a test"}"#.into())
            }
            ("GET", "/api/v1/runs?children_of=claude-code%2Fc-1") => (
                200,
                r#"{"runs":[{"id":"run_1","agent":"codex","state":"running","folder":"/w",
                    "started_at":"2026-12-06T18:00:00Z",
                    "session":{"agent":"codex","id":"ses_2"}}]}"#
                    .into(),
            ),
            other => panic!("unexpected {other:?}"),
        }
    }));
    let data = data_dir_with_token("tok");
    let run = |args: &[&str]| {
        let out = pinrail()
            .args(args)
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .output()
            .unwrap();
        assert_eq!(
            out.status.code(),
            Some(0),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    run(&["start", "codex", "--folder", "/", "--task", "Fix it"]);
    run(&["send", "codex/ses_2", "Add a test"]);
    let mine = run(&["runs", "--mine"]);
    assert!(mine.contains("run_1"), "{mine}");
}

#[test]
fn start_starts_a_chat_with_no_folder() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("GET", "/api/v1/hosts") => (
            200,
            r#"{"hosts":[{"id":"local","name":"This computer"},{"id":"h_1","name":"Build"}]}"#
                .into(),
        ),
        ("POST", "/api/v1/runs") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            let there = body["task"] == "How full is the disk?";
            assert_eq!(body["host"], if there { "h_1" } else { "local" });
            assert_eq!(body["chat"], true);
            assert_eq!(body["folder"], serde_json::Value::Null);
            (
                201,
                r#"{"run":{"id":"run_1","agent":"codex","state":"running",
                        "folder":"/data/chats/ses_2"},
                    "session":{"agent":"codex","id":"ses_2"}}"#
                    .into(),
            )
        }
        other => panic!("unexpected request {other:?}"),
    }));
    let data = data_dir_with_token("tok");
    let start = |args: &[&str]| {
        pinrail()
            .args(["start", "codex", "--chat"])
            .args(args)
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .output()
            .unwrap()
    };
    for args in [
        &["--task", "What is a monad?"][..],
        &["--task", "How full is the disk?", "--host", "build"],
    ] {
        let out = start(args);
        let said = String::from_utf8_lossy(&out.stderr);
        assert_eq!(out.status.code(), Some(0), "{said}");
    }
}

#[test]
fn start_starts_an_agent_in_a_folder_of_a_server() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("GET", "/api/v1/hosts") => (
            200,
            r#"{"hosts":[{"id":"local","name":"This computer"},{"id":"h_1","name":"Build"}]}"#
                .into(),
        ),
        ("GET", p) if p.starts_with("/api/v1/hosts/h_1/folders?path=") => {
            assert!(p.ends_with("code%2Fapp"), "{p}");
            (200, r#"{"path":"/home/dev/code/app","folders":[]}"#.into())
        }
        ("POST", "/api/v1/runs") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(body["host"], "h_1");
            assert_eq!(body["folder"], "/home/dev/code/app");
            (
                201,
                r#"{"run":{"id":"run_1","agent":"codex","state":"running",
                        "folder":"/home/dev/code/app"},
                    "session":{"agent":"codex","id":"ses_2"}}"#
                    .into(),
            )
        }
        other => panic!("unexpected {other:?}"),
    }));
    let data = data_dir_with_token("tok");
    let start = |host: &str| {
        let out = pinrail()
            .args(["start", "codex", "--host", host, "--folder", "~/code/app"])
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .output()
            .unwrap();
        let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
        (out.status.code(), text(&out.stdout), text(&out.stderr))
    };
    for host in ["build", "h_1"] {
        let (code, stdout, stderr) = start(host);
        assert_eq!(code, Some(0), "{stderr}");
        assert!(stdout.contains("run_1"), "{stdout}");
    }
    let (code, _, stderr) = start("gpu");
    assert_eq!(code, Some(1));
    assert!(stderr.contains("This computer, Build"), "{stderr}");
}

#[test]
fn resume_resumes_a_session_by_its_handle_and_waits_for_the_task() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("GET", "/api/v1/sessions/claude-code/c-1/handles/review") => (
            200,
            r#"{"agent":"codex","id":"ses_2","handle":"review","run":"run_1"}"#.into(),
        ),
        ("POST", "/api/v1/sessions/codex/ses_2/resume") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert!(body["cols"].is_u64() && body["rows"].is_u64(), "{body}");
            (
                201,
                r#"{"run":{"id":"run_2","agent":"codex","state":"running","folder":"/w"},
                    "session":{"agent":"codex","id":"ses_2"}}"#
                    .into(),
            )
        }
        ("POST", "/api/v1/sessions/codex/ses_2/messages") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(body["text"], "Review the fixes");
            (201, r#"{"id": 9, "route": "queue"}"#.into())
        }
        ("GET", p) if p.starts_with("/api/v1/sessions/codex/ses_2/wait?") => {
            assert!(p.contains("message=9"), "{p}");
            (
                200,
                r#"{"id": "ses_2", "agent": "codex", "attention": "finished"}"#.into(),
            )
        }
        ("GET", "/api/v1/sessions/codex/ses_2?parts=statuses%2Citems%2Cmessages") => {
            (200, THREAD.into())
        }
        other => panic!("unexpected {other:?}"),
    }));
    let data = data_dir_with_token("tok");
    let out = pinrail()
        .args(["resume", "review", "--task", "Review the fixes", "--wait"])
        .env("PINRAIL_JSON", "0")
        .env("PINRAIL_URL", &server.url)
        .env("PINRAIL_DATA_DIR", &data.0)
        .env("CLAUDECODE", "1")
        .env("CLAUDE_CODE_SESSION_ID", "c-1")
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        stdout.starts_with("Resumed codex in /w: run_2\nSession: ses_2\nHandle: review\n"),
        "{stdout}"
    );
    assert!(stdout.contains("pinrail send review"), "{stdout}");
    assert!(stdout.contains("\nAmber Iron (ses_1)\n"), "{stdout}");
}

#[test]
fn send_to_a_stopped_session_says_how_to_resume_it() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("POST", "/api/v1/sessions/codex/ses_1/messages") => {
            (201, r#"{"id": 4, "route": "queue"}"#.into())
        }
        ("GET", "/api/v1/sessions/codex/ses_1?parts=") => (
            200,
            r#"{"session":{"agent":"codex","id":"ses_1","attention":"finished",
                "presence":{"state":"stopped","stop_reason":"exited"},
                "resume":{"resume":true,"while_running":false}}}"#
                .into(),
        ),
        other => panic!("unexpected {other:?}"),
    }));
    let data = data_dir_with_token("tok");
    let out = pinrail()
        .args(["send", "codex/ses_1", "Review the fixes"])
        .env("PINRAIL_JSON", "0")
        .env("PINRAIL_URL", &server.url)
        .env("PINRAIL_DATA_DIR", &data.0)
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        "Sent message 4 to ses_1.\nThe session is stopped: the message waits until it is \
         resumed with pinrail resume codex/ses_1\n"
    );
}

#[test]
fn runs_mine_prints_where_each_agent_stands() {
    let server = MockServer::start(Box::new(|method, path, _| {
        match (method, path) {
        ("GET", "/api/v1/runs?state=live&children_of=claude-code%2Fme") => (200, r#"{"runs": []}"#.into()),
        ("GET", "/api/v1/runs?children_of=claude-code%2Fme&all=true") => (200, r#"{"runs": []}"#.into()),
        ("GET", "/api/v1/runs?children_of=claude-code%2Fme") => (
            200,
            r#"{"runs": [
              {"id": "run_1", "agent": "codex", "handle": "api", "host": "h_1", "host_name": "Build",
               "session": {"id": "ses_1", "agent": "codex", "generated_name": "Amber Iron",
                 "attention": "needs_you", "repo": "acme/api", "title": "Fix the login",
                 "status": {"kind": "step", "text": "Running the tests", "at": "2026-12-06T18:40:00Z"}}},
              {"id": "run_2", "agent": "codex", "handle": "web", "host": "local",
               "session": {"id": "ses_2", "agent": "codex", "generated_name": "Calm Neon",
                 "attention": "finished", "repo": "acme/web", "title": "Build the page",
                 "presence": {"state": "stopped"},
                 "run_end": {"reason": "exited", "exit_code": 1, "exit_signal": null},
                 "status": {"kind": "done", "text": "Built it", "at": "2026-12-06T18:41:00Z"}}},
              {"id": "run_3", "agent": "codex", "handle": null, "host": "local",
               "session": {"id": "ses_3", "agent": "codex", "generated_name": "Dry Xenon",
                 "attention": "working", "folder": "/tmp/docs", "title": null, "status": null}}
            ]}"#
            .into(),
        ),
        other => panic!("unexpected {other:?}"),
    }
    }));
    let data = data_dir_with_token("person-secret");
    let runs = |args: &[&str]| {
        let out = pinrail()
            .args(["runs", "--mine"])
            .args(args)
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "me")
            .env("TZ", "UTC")
            .output()
            .unwrap();
        assert_eq!(
            out.status.code(),
            Some(0),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    assert_eq!(
        runs(&[]),
        "- api · Amber Iron (ses_1) · codex · **needs you** · acme/api · run_1 on Build\n  \
           Stage: Fix the login, open · Last status: Running the tests (2026-12-06 18:40)\n\
         - web · Calm Neon (ses_2) · codex · **stopped (exited with code 1)** · acme/web · run_2\n  \
           Stage: Build the page, done · Last status: Built it (2026-12-06 18:41)\n\
         - Dry Xenon (ses_3) · codex · working · /tmp/docs · run_3\n  \
           No stage started.\n"
    );
    assert_eq!(runs(&["--live"]), "No runs.\n");
    assert_eq!(runs(&["--all"]), "No runs.\n");
}

#[test]
fn list_mine_lists_the_reviews_of_the_agents_this_session_started() {
    let server = MockServer::start(Box::new(|method, path, _| {
        assert_eq!(method, "GET");
        // of every project: an agent can work in another one
        match path {
            "/api/v1/reviews?status=pending&children_of=claude-code%2Fc-1" => (
                200,
                r#"{"reviews":[{"id":"r_1","status":"pending","kind":"question",
                    "title":"Which port?"}],"total":1,"has_more":false}"#
                    .into(),
            ),
            "/api/v1/reviews?children_of=claude-code%2Fc-1" => {
                (200, r#"{"reviews":[],"total":0,"has_more":false}"#.into())
            }
            other => panic!("unexpected {other}"),
        }
    }));
    let list = |args: &[&str]| {
        let out = pinrail()
            .args(["list", "--mine"])
            .args(args)
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .output()
            .unwrap();
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert_eq!(out.status.code(), Some(0), "{stderr}");
        String::from_utf8(out.stdout).unwrap()
    };
    let pending = list(&[]);
    assert!(
        pending.starts_with(
            "1 pending review from the agents this session started; --all for those that ended too.\n\n\
             - r_1 · pending · questions · Which port?"
        ),
        "{pending}"
    );
    assert_eq!(
        list(&["--all"]),
        "0 reviews from the agents this session started.\n"
    );
}

#[test]
fn archive_and_unarchive_name_the_session_and_who_asks() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", "/api/v1/sessions/claude-code/c-1/handles/api") => (
            200,
            r#"{"agent":"codex","id":"ses_1","run":"run_1","relation":"child"}"#.into(),
        ),
        ("GET", "/api/v1/sessions/claude-code/c-1/handles/web") => (
            200,
            r#"{"agent":"codex","id":"ses_2","run":"run_2","relation":"sibling"}"#.into(),
        ),
        // an archived session is found by its id too
        ("GET", "/api/v1/sessions?q=ses_1&limit=5&include_archived=true") => (
            200,
            r#"{"sessions":[{"agent":"codex","id":"ses_1"}]}"#.into(),
        ),
        ("PUT" | "DELETE", "/api/v1/sessions/codex/ses_1/archive?by=claude-code%2Fc-1")
        | ("PUT", "/api/v1/sessions/codex/ses_1/archive") => (204, String::new()),
        other => panic!("unexpected {other:?}"),
    }));
    let data = data_dir_with_token("tok");
    let run = |args: &[&str], agent: bool| {
        let mut command = pinrail();
        command
            .args(args)
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0);
        if agent {
            command
                .env("CLAUDECODE", "1")
                .env("CLAUDE_CODE_SESSION_ID", "c-1");
        }
        let out = command.output().unwrap();
        (
            out.status.code(),
            String::from_utf8(out.stdout).unwrap(),
            String::from_utf8(out.stderr).unwrap(),
        )
    };
    let archived = "Archived ses_1. To bring it back, run: pinrail unarchive ses_1\n";
    let (code, stdout, stderr) = run(&["archive", "api"], true);
    assert_eq!((code, stdout.as_str()), (Some(0), archived), "{stderr}");
    let (code, stdout, stderr) = run(&["unarchive", "ses_1"], true);
    assert_eq!(
        (code, stdout.as_str()),
        (Some(0), "Unarchived ses_1.\n"),
        "{stderr}"
    );
    // from the person's own terminal
    let (code, stdout, stderr) = run(&["archive", "ses_1"], false);
    assert_eq!((code, stdout.as_str()), (Some(0), archived), "{stderr}");
    // another agent's session, by the handle they share
    let (code, _, stderr) = run(&["archive", "web"], true);
    assert_eq!(code, Some(1));
    assert!(stderr.contains("did not start web"), "{stderr}");
}

#[test]
fn mine_needs_an_agent_session() {
    let data = data_dir_with_token("person-secret");
    for command in ["runs", "list"] {
        let out = pinrail()
            .args([command, "--mine"])
            .env("PINRAIL_URL", "http://127.0.0.1:9")
            .env("PINRAIL_DATA_DIR", &data.0)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(1));
        let stderr = String::from_utf8_lossy(&out.stderr);
        assert!(
            stderr.contains(&format!("pinrail {command} --mine")),
            "{stderr}"
        );
    }
}

#[test]
fn start_runs_an_agent_as_the_person_and_says_how_to_attach() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("POST", "/api/v1/runs") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(body["agent"], "claude-code");
            assert_eq!(body["task"], "fix the login");
            assert_eq!(body["args"], serde_json::json!(["--model", "opus"]));
            assert!(body["folder"].as_str().unwrap().ends_with("work"));
            (
                    201,
                    r#"{"run":{"id":"run_1","agent":"claude-code","state":"running","folder":"/w/work"},
                        "session":{"agent":"claude-code","id":"ses_01JQ","agent_session":"s-1"}}"#
                        .into(),
                )
        }
        _ => (404, "{}".into()),
    }));
    let data = data_dir_with_token("tok");
    let work = data.0.join("work");
    std::fs::create_dir(&work).unwrap();
    let out = pinrail()
        .env_remove("PINRAIL_JSON")
        .args([
            "start",
            "claude-code",
            "--task",
            "fix the login",
            "--folder",
        ])
        .arg(&work)
        .args(["--", "--model", "opus"])
        .env("PINRAIL_URL", &server.url)
        .env("PINRAIL_DATA_DIR", &data.0)
        .output()
        .unwrap();
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(stdout.contains("Session: ses_01JQ"), "{stdout}");
    assert!(stdout.contains("pinrail attach run_1"), "{stdout}");
    assert!(stdout.contains("pinrail session wait run_1"), "{stdout}");
    assert!(stdout.contains("pinrail send run_1"), "{stdout}");
    assert_eq!(server.authorizations(), ["Bearer tok"]);
}

#[test]
fn start_names_the_session_and_waits_for_its_first_turn() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("POST", "/api/v1/runs") => (
            201,
            r#"{"run":{"id":"run_1","agent":"codex","state":"running","folder":"/w"},
                "session":{"agent":"codex","id":"ses_1","agent_session":null}}"#
                .into(),
        ),
        ("PATCH", "/api/v1/sessions/codex/ses_1") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(body["name"], "Login fix");
            (204, String::new())
        }
        ("GET", p) if p.starts_with("/api/v1/sessions/codex/ses_1/wait?") => {
            assert!(p.contains("after_turn=0"), "{p}");
            (
                200,
                r#"{"id": "ses_1", "agent": "codex", "attention": "finished"}"#.into(),
            )
        }
        ("GET", "/api/v1/sessions/codex/ses_1?parts=statuses%2Citems%2Cmessages") => {
            (200, THREAD.into())
        }
        other => panic!("unexpected {other:?}"),
    }));
    let data = data_dir_with_token("tok");
    let start = |json: bool| {
        pinrail()
            .args([
                "start",
                "codex",
                "--task",
                "Fix the login",
                "--name",
                "Login fix",
                "--wait",
            ])
            .env("PINRAIL_JSON", if json { "1" } else { "0" })
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .current_dir(std::env::temp_dir())
            .output()
            .unwrap()
    };
    let out = start(false);
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(
        stdout.starts_with("Started codex in /w: run_1\n"),
        "{stdout}"
    );
    assert!(
        stdout.contains("\nAmber Iron (ses_1)\ncodex · finished"),
        "{stdout}"
    );

    // the JSON keeps the run beside the session it waited for
    let out = start(true);
    let printed: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(printed["run"]["id"], "run_1");
    assert_eq!(printed["thread"]["session"]["attention"], "finished");
    // the start, the rename and the read act as the person, twice; the
    // long polls need no token
    assert_eq!(server.authorizations(), ["Bearer tok"; 6]);
}

#[test]
fn runs_and_stop_go_to_the_runs_routes() {
    let server = MockServer::start(Box::new(|method, path, body| {
        match (method, path) {
        ("GET", "/api/v1/runs?state=live") => (
            200,
            r#"{"runs":[
                {"id":"run_1","host":"local","host_name":"This computer","state":"running","agent":"codex","folder":"/w","session":null,"end_reason":null},
                {"id":"run_2","host":"h_1","host_name":"hetzner","state":"running","agent":"codex","folder":"/root","session":{"id":"ses_2"},"end_reason":null}
            ]}"#.into(),
        ),
        ("POST", "/api/v1/runs/run_1/stop") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(body["force"], true);
            (202, String::new())
        }
        _ => (404, "{}".into()),
    }
    }));
    let data = data_dir_with_token("tok");
    let run = |args: &[&str]| {
        pinrail()
            .env_remove("PINRAIL_JSON")
            .args(args)
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .output()
            .unwrap()
    };
    let listed = run(&["runs", "--live"]);
    assert_eq!(
        String::from_utf8_lossy(&listed.stdout),
        "- run_1 · running · codex · /w\n\
         - run_2 · running · codex · /root on hetzner · session ses_2\n"
    );
    let stopped = run(&["stop", "run_1", "--force"]);
    assert_eq!(stopped.status.code(), Some(0));
    assert!(String::from_utf8_lossy(&stopped.stdout).starts_with("Stopping run_1."));
    assert_eq!(server.authorizations(), ["Bearer tok", "Bearer tok"]);
}

#[test]
fn output_prints_the_last_lines_a_run_showed() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", "/api/v1/runs/run_1/output?lines=50") => (
            200,
            r#"{"text":"cargo test\n\u001b[32mtest result: ok\u001b[0m"}"#.into(),
        ),
        _ => (404, "{}".into()),
    }));
    let data = data_dir_with_token("tok");
    let out = pinrail()
        .env_remove("PINRAIL_JSON")
        .args(["output", "run_1", "--lines", "50"])
        .env("PINRAIL_URL", &server.url)
        .env("PINRAIL_DATA_DIR", &data.0)
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    // a line of its own at the end, and no escape sequence of the agent's
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        "cargo test\ntest result: ok\n"
    );
    assert_eq!(server.authorizations(), ["Bearer tok"]);
}

#[test]
fn output_waits_until_the_run_shows_a_text() {
    let mut reads = 0;
    let server = MockServer::start(Box::new(move |method, path, _| match (method, path) {
        ("GET", "/api/v1/runs/run_1/output?lines=20") => {
            reads += 1;
            let text = if reads < 3 {
                "building"
            } else {
                "building\ntests passed"
            };
            (200, serde_json::json!({ "text": text }).to_string())
        }
        ("GET", "/api/v1/runs/run_1") => (200, r#"{"id":"run_1","ended_at":null}"#.into()),
        ("GET", "/api/v1/runs/run_2/output?lines=20") => (200, r#"{"text":"exited"}"#.into()),
        ("GET", "/api/v1/runs/run_2") => (
            200,
            r#"{"id":"run_2","ended_at":"2026-11-23T10:00:00Z"}"#.into(),
        ),
        _ => (404, "{}".into()),
    }));
    let data = data_dir_with_token("tok");
    let run = |args: &[&str]| {
        pinrail()
            .env_remove("PINRAIL_JSON")
            .args(args)
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .output()
            .unwrap()
    };
    let shown = run(&["output", "run_1", "--wait-for", "tests passed"]);
    assert_eq!(
        shown.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&shown.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&shown.stdout),
        "building\ntests passed\n"
    );

    // a text that never shows: what the run shows, and exit 4
    let waited = run(&[
        "output",
        "run_1",
        "--wait-for",
        "deployed",
        "--timeout",
        "1",
    ]);
    assert_eq!(waited.status.code(), Some(4));
    assert_eq!(
        String::from_utf8_lossy(&waited.stdout),
        "building\ntests passed\n"
    );

    // a run that ended is not waited for
    let ended = run(&["output", "run_2", "--wait-for", "deployed"]);
    assert_eq!(ended.status.code(), Some(1));
    assert_eq!(String::from_utf8_lossy(&ended.stdout), "exited\n");
    assert!(
        String::from_utf8_lossy(&ended.stderr).contains("ended"),
        "{}",
        String::from_utf8_lossy(&ended.stderr)
    );
}

#[test]
fn output_finds_a_text_shown_just_before_the_run_ended() {
    // the first read misses the text, and the run has ended by the time
    // it is checked: its last output shows the text
    let mut reads = 0;
    let server = MockServer::start(Box::new(move |method, path, _| match (method, path) {
        ("GET", "/api/v1/runs/run_1/output?lines=20") => {
            reads += 1;
            let text = if reads < 2 {
                "building"
            } else {
                "building\ndone"
            };
            (200, serde_json::json!({ "text": text }).to_string())
        }
        ("GET", "/api/v1/runs/run_1") => (
            200,
            r#"{"id":"run_1","ended_at":"2026-11-23T10:00:00Z"}"#.into(),
        ),
        _ => (404, "{}".into()),
    }));
    let data = data_dir_with_token("tok");
    let out = pinrail()
        .env_remove("PINRAIL_JSON")
        .args(["output", "run_1", "--wait-for", "done"])
        .env("PINRAIL_URL", &server.url)
        .env("PINRAIL_DATA_DIR", &data.0)
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(String::from_utf8_lossy(&out.stdout), "building\ndone\n");
}

#[test]
fn a_grok_hook_reports_its_session_s_prompt() {
    let input: serde_json::Value = serde_json::from_str(&hook_input("grok", "prompt")).unwrap();
    let session = input["sessionId"].as_str().unwrap();
    let posted = Arc::new(Mutex::new(Vec::new()));
    let kept = posted.clone();
    let server = MockServer::start(Box::new(move |_, path, body| {
        kept.lock()
            .unwrap()
            .push((path.to_string(), body.to_string()));
        (204, String::new())
    }));
    let (code, _, _) = hook(
        &["grok", "prompt"],
        &input.to_string(),
        &[
            ("PINRAIL_URL", server.url.as_str()),
            ("GROK_SESSION_ID", session),
        ],
    );
    assert_eq!(code, 0);
    let posted = posted.lock().unwrap();
    let (path, body) = &posted[0];
    assert!(
        path.contains(&format!("/sessions/grok/{session}/reports")),
        "{path}"
    );
    let body: serde_json::Value = serde_json::from_str(body).unwrap();
    assert_eq!(body["event"], "prompt");
    assert_eq!(
        body["detail"]["prompt"],
        "Run the shell command `ls` and tell me how many files there are."
    );
}

#[test]
fn a_hook_takes_the_agent_process_its_input_names_only_from_its_parent() {
    let posted = Arc::new(Mutex::new(Vec::new()));
    let kept = posted.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        kept.lock().unwrap().push(body.to_string());
        (204, String::new())
    }));
    let mut input: serde_json::Value = serde_json::from_str(&hook_input("pi", "prompt")).unwrap();
    // this test runs the hook: it is the hook's parent, as Pi is
    let me = std::process::id();
    for (pid, taken) in [(me, true), (1, false)] {
        input["pid"] = serde_json::json!(pid);
        let (code, _, _) = hook(
            &["pi", "prompt"],
            &input.to_string(),
            &[("PINRAIL_URL", server.url.as_str())],
        );
        assert_eq!(code, 0);
        let body: serde_json::Value =
            serde_json::from_str(posted.lock().unwrap().last().unwrap()).unwrap();
        assert_eq!(
            body["process"]["pid"] == serde_json::json!(me),
            taken,
            "{pid}"
        );
        if !taken {
            assert!(body.get("process").is_none(), "{body}");
        }
    }
}

/// `pinrail browser` as an agent runs it in its session `c-1`, printing
/// the Markdown an agent reads, with these variables added.
fn browser(server: &MockServer, args: &[&str], env: &[(&str, &str)]) -> (i32, String, String) {
    let mut cmd = pinrail();
    cmd.arg("browser")
        .args(args)
        .env("PINRAIL_JSON", "0")
        .env("PINRAIL_URL", &server.url)
        .env("CLAUDECODE", "1")
        .env("CLAUDE_CODE_SESSION_ID", "c-1")
        .envs(env.iter().copied())
        .current_dir(std::env::temp_dir());
    let out = cmd.output().unwrap();
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).to_string(),
        String::from_utf8_lossy(&out.stderr).to_string(),
    )
}

#[test]
fn browser_console_reads_the_sessions_tab_and_prints_the_next_cursor() {
    let server = MockServer::start(Box::new(|_, _, _| {
        let listed = serde_json::json!({
            "tab": { "id": "7", "url": "http://localhost:5173/settings", "title": "Settings" },
            "entries": [
                { "seq": 41, "kind": "console", "level": "warn", "text": "Slow render" },
                { "seq": 42, "kind": "exception", "level": "error",
                  "text": "TypeError: save is not a function",
                  "url": "http://localhost:5173/src/form.ts", "line": 40, "column": 9,
                  "stack": [{ "function": "onClick", "url": "http://localhost:5173/src/form.ts",
                              "line": 40, "column": 9 }] },
            ],
            "cursor": "c_42", "more": false, "earlier": 3, "dropped": 12,
        });
        (200, listed.to_string())
    }));
    let args = [
        "console",
        "--level",
        "error,warn",
        "--since",
        "c_3",
        "--grep",
        "save",
        "--tab",
        "7",
    ];
    let (code, stdout, stderr) = browser(&server, &args, &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        server.requests(),
        [
            "GET /api/v1/sessions/claude-code/c-1/browser/console?limit=50&level=error%2Cwarn&after=c_3&grep=save&tab=7"
        ]
    );
    assert_eq!(
        stdout,
        "2 console messages from Settings (http://localhost:5173/settings):\n\
         3 earlier messages are not shown; --limit prints more.\n\
         12 older messages were dropped: Pinrail keeps the last 2,000 of a tab.\n\
         - warn  Slow render\n\
         - error  TypeError: save is not a function  (/src/form.ts:40:9)\n\
         \x20   at onClick (/src/form.ts:40:9)\n\
         Next: pinrail browser console --since c_42\n"
    );
    // a session that Pinrail does not host sends no token
    assert!(server.authorizations().is_empty());
}

#[test]
fn browser_sends_the_token_of_the_run_it_is_part_of() {
    let server = MockServer::start(Box::new(|_, _, _| (200, r#"{"tabs":[]}"#.to_string())));
    let run = [("PINRAIL_RUN_TOKEN", "tok-1")];
    let (code, stdout, stderr) = browser(&server, &["tabs"], &run);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.starts_with("No tab is shared with this session."),
        "{stdout}"
    );
    assert_eq!(server.authorizations(), ["Run tok-1"]);
}

#[test]
fn browser_tabs_lists_the_tabs_shared_with_the_session() {
    let server = MockServer::start(Box::new(|_, _, _| {
        let listed = serde_json::json!({ "tabs": [
            { "id": "7", "url": "http://localhost:5173/settings", "title": "Settings",
              "state": "shared", "actions": false, "connected": true, "capture": "light" },
            { "id": "8", "url": "http://localhost:5173/live", "title": "Live",
              "state": "shared", "actions": true, "connected": true, "capture": "full" },
            { "id": "9", "url": "https://example.com/", "title": "Example",
              "state": "paused", "actions": false, "connected": true, "capture": "light" },
        ] });
        (200, listed.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["tabs"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "3 tabs are shared with this session:\n\
         - 7  Settings  http://localhost:5173/settings  (read only, light capture)\n\
         - 8  Live  http://localhost:5173/live  (actions allowed, full capture)\n\
         - 9  Example  https://example.com/  (paused: the tab moved to another site)\n"
    );
}

#[test]
fn browser_console_wait_for_asks_again_from_the_cursor_until_the_timeout() {
    let polls = Arc::new(Mutex::new(0));
    let asked = polls.clone();
    let server = MockServer::start(Box::new(move |_, _, _| {
        let mut polls = asked.lock().unwrap();
        *polls += 1;
        let waited = serde_json::json!({
            "matched": false, "entries": [], "cursor": format!("c_{}", 10 + *polls),
            "tab": { "id": "7", "url": "http://localhost:5173/", "title": "" },
        });
        (200, waited.to_string())
    }));
    let args = ["console", "--wait-for", "server ready", "--timeout", "0"];
    let (code, stdout, stderr) = browser(&server, &args, &[]);
    assert_eq!(code, 4, "{stderr}");
    assert!(
        stderr.contains("no console message contained \"server ready\""),
        "{stderr}"
    );
    assert!(
        stdout.contains("Next: pinrail browser console --since c_11"),
        "{stdout}"
    );
    assert_eq!(
        server.requests(),
        ["GET /api/v1/sessions/claude-code/c-1/browser/console?wait_for=server%20ready&timeout=0"]
    );

    // a message that matches ends the wait, and is printed
    let server = MockServer::start(Box::new(|_, path, _| {
        let matched = path.contains("after=c_5");
        let entries = if matched {
            serde_json::json!([{ "level": "info", "text": "server ready on 5173" }])
        } else {
            serde_json::json!([])
        };
        let waited = serde_json::json!({
            "matched": matched, "cursor": "c_5", "entries": entries,
            "tab": { "id": "7", "url": "http://localhost:5173/", "title": "" },
        });
        (200, waited.to_string())
    }));
    let args = ["console", "--wait-for", "server ready", "--timeout", "30"];
    let (code, stdout, stderr) = browser(&server, &args, &[]);
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("- info  server ready on 5173"), "{stdout}");
    assert_eq!(server.requests().len(), 2);
}

#[test]
fn browser_network_lists_a_request_per_line() {
    let server = MockServer::start(Box::new(|_, _, _| {
        let listed = serde_json::json!({
            "tab": { "id": "7", "url": "http://localhost:5173/settings", "title": "Settings" },
            "requests": [
                { "marker": "navigation", "url": "http://localhost:5173/settings" },
                { "id": "r_1", "method": "GET", "url": "http://localhost:5173/settings", "status": 200,
                  "type": "document", "size": 2048, "duration_ms": 250 },
                { "id": "r_2", "method": "POST", "url": "http://localhost:5173/api/save", "status": 500,
                  "type": "fetch", "size": 31, "duration_ms": 500 },
                { "id": "r_3", "method": "GET", "url": "https://cdn.example/app.js", "type": "script",
                  "failed": "net::ERR_CONNECTION_REFUSED" },
                { "id": "r_4", "method": "GET", "url": "http://localhost:5173/slow", "type": "fetch" },
            ],
            "cursor": "n_33", "more": false, "earlier": 0, "dropped": 0,
        });
        (200, listed.to_string())
    }));
    let args = ["network", "--failed", "--method", "POST", "--grep", "/api/"];
    let (code, stdout, stderr) = browser(&server, &args, &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        server.requests(),
        [
            "GET /api/v1/sessions/claude-code/c-1/browser/network?limit=50&failed=true&url=%2Fapi%2F&method=POST"
        ]
    );
    assert_eq!(
        stdout,
        "4 requests from Settings (http://localhost:5173/settings):\n\
         -- Navigated to /settings --\n\
         - r_1  GET  /settings  200  document  2.0 kB  250 ms\n\
         - r_2  POST  /api/save  500  fetch  31 B  500 ms\n\
         - r_3  GET  https://cdn.example/app.js  failed: net::ERR_CONNECTION_REFUSED  script\n\
         - r_4  GET  /slow  pending  fetch\n\
         Next: pinrail browser network --since n_33\n"
    );
}

/// A request as the app holds it, with its headers.
fn saved_request() -> serde_json::Value {
    serde_json::json!({
        "id": "r_2", "method": "POST", "url": "http://localhost:5173/api/save",
        "status": 500, "status_text": "Internal Server Error", "type": "fetch",
        "mime": "application/json", "size": 31, "duration_ms": 500,
        "request_headers": { "Authorization": "[redacted]" },
        "response_headers": { "Content-Type": "application/json" },
    })
}

#[test]
fn browser_request_prints_the_headers_when_asked() {
    let server = MockServer::start(Box::new(|_, _, _| (200, saved_request().to_string())));
    let (code, stdout, stderr) = browser(&server, &["request", "r_2"], &[]);
    assert_eq!(code, 0, "{stderr}");
    let facts = "r_2  POST http://localhost:5173/api/save\n\
                 Status: 500 Internal Server Error\n\
                 Type: fetch\n\
                 Content type: application/json\n\
                 Size: 31 B\n\
                 Duration: 500 ms\n";
    assert_eq!(stdout, facts);
    assert_eq!(
        server.requests(),
        ["GET /api/v1/sessions/claude-code/c-1/browser/network/r_2"]
    );

    let (code, stdout, stderr) = browser(&server, &["request", "r_2", "--headers"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        format!(
            "{facts}\nRequest headers:\n  Authorization: [redacted]\n\
             \nResponse headers:\n  Content-Type: application/json\n"
        )
    );
}

#[test]
fn browser_says_what_to_do_when_no_tab_is_shared() {
    let server = MockServer::start(Box::new(|_, _, _| {
        (
            409,
            r#"{"error":"no_shared_tab","message":"No tab is shared with this session. Ask the person to share a tab with it from the Pinrail side panel in their browser.","violations":[]}"#
                .to_string(),
        )
    }));
    let (code, _, stderr) = browser(&server, &["console"], &[]);
    assert_eq!(code, 2, "{stderr}");
    assert!(stderr.contains("Ask the person to share a tab"), "{stderr}");
}

#[test]
fn browser_without_a_session_says_it_found_none() {
    let server = MockServer::start(Box::new(|_, _, _| panic!("nothing is sent")));
    let (code, _, stderr) = run(&server, &["browser", "tabs"]);
    assert_eq!(code, 1, "{stderr}");
    assert!(stderr.contains("needs an agent session"), "{stderr}");
}

#[test]
fn browser_request_prints_the_bodies_when_asked() {
    let server = MockServer::start(Box::new(|method, _, body| match method {
        "GET" => (200, saved_request().to_string()),
        _ => {
            let asked: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(
                asked,
                serde_json::json!({ "command": "body", "params": { "request": "r_2" } })
            );
            let bodies = serde_json::json!({
                "request_body": { "text": "{\"name\":\"\"}", "cut": false },
                "response_body": { "text": "{\"error\":\"name is required\"}", "cut": false },
            });
            (200, bodies.to_string())
        }
    }));
    let (code, stdout, stderr) = browser(&server, &["request", "r_2", "--body"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.ends_with(
            "Duration: 500 ms\n\
             \nRequest body:\n\n```\n{\"name\":\"\"}\n```\n\
             \nResponse body:\n\n```\n{\"error\":\"name is required\"}\n```\n"
        ),
        "{stdout}"
    );
    assert_eq!(
        server.requests()[1],
        "POST /api/v1/sessions/claude-code/c-1/browser/commands"
    );
}

#[test]
fn browser_dom_sends_the_selector_and_prints_the_outline() {
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        seen.lock()
            .unwrap()
            .push(serde_json::from_str(body).unwrap());
        let outline = serde_json::json!({
            "selector": "form.cart", "matches": 1, "depth": 2, "nodes": 3, "cut": false, "deeper": [],
            "root": { "tag": "form", "classes": ["cart"], "children": [
                { "tag": "input", "id": "coupon", "attributes": { "type": "text" } },
                { "tag": "button", "classes": ["checkout"], "text": "Check out" },
            ] },
        });
        (200, outline.to_string())
    }));
    let run = [("PINRAIL_RUN_TOKEN", "tok-1")];
    let args = ["dom", "form.cart", "--depth", "2", "--tab", "7"];
    let (code, stdout, stderr) = browser(&server, &args, &run);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "form.cart\n\
         \x20 input#coupon[type=text]\n\
         \x20 button.checkout \"Check out\"\n"
    );
    assert_eq!(
        sent.lock().unwrap()[0],
        serde_json::json!({
            "command": "dom", "tab": "7",
            "params": { "selector": "form.cart", "depth": 2, "html": false, "a11y": false },
        })
    );
    assert_eq!(server.authorizations(), ["Run tok-1"]);
}

#[test]
fn browser_source_sends_the_selector_and_prints_the_component() {
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        let asked: serde_json::Value = serde_json::from_str(body).unwrap();
        seen.lock().unwrap().push(asked.clone());
        let selector = asked["params"]["selector"].as_str().unwrap_or("");
        let answer = match selector {
            "button.save" => serde_json::json!({
                "selector": "button.save", "matches": 2,
                "component": {
                    "framework": "react",
                    "names": ["SaveButton", "SettingsForm"],
                    "file": "/src/SaveButton.tsx",
                    "line": 12,
                    "column": 5,
                },
            }),
            "p.note" => serde_json::json!({
                "selector": "p.note", "matches": 1,
                "component": {
                    "framework": "svelte",
                    "names": [],
                    "file": "src/Note.svelte",
                    "line": 3,
                    "column": null,
                },
            }),
            "span.label" => serde_json::json!({
                "selector": "span.label", "matches": 1,
                "component": {
                    "framework": "phoenix",
                    "names": ["AppWeb.CoreComponents.button", "AppWeb.UserLive.render"],
                    "file": "lib/app_web/components/core_components.ex",
                    "line": 123,
                    "column": null,
                    "caller": { "file": "lib/app_web/live/user_live.ex", "line": 31 },
                },
            }),
            "button.pay" => serde_json::json!({
                "selector": "button.pay", "matches": 1, "component": null,
                "listeners": [
                    { "type": "click", "file": "/js/cart.js", "line": 5, "column": 63 },
                    { "type": "keydown", "file": "/js/keys.js", "line": 12, "column": 3 },
                ],
            }),
            _ => serde_json::json!({
                "selector": selector, "matches": 1, "component": null,
            }),
        };
        (200, answer.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["source", "span.label"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Component of `span.label`:\n\
         \x20 Component: AppWeb.CoreComponents.button in AppWeb.UserLive.render\n\
         \x20 Source: lib/app_web/components/core_components.ex:123\n\
         \x20 Used at: lib/app_web/live/user_live.ex:31\n\
         \x20 Framework: phoenix\n"
    );

    let (code, stdout, stderr) = browser(&server, &["source", "button.save", "--tab", "7"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "`button.save` matches 2 elements; this is the first.\n\
         Component of `button.save`:\n\
         \x20 Component: SaveButton in SettingsForm\n\
         \x20 Source: /src/SaveButton.tsx:12:5\n\
         \x20 Framework: react\n"
    );
    assert_eq!(
        sent.lock().unwrap()[1],
        serde_json::json!({
            "command": "source", "tab": "7",
            "params": { "selector": "button.save" },
        })
    );

    let (code, stdout, stderr) = browser(&server, &["source", "p.note"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Component of `p.note`:\n\
         \x20 Source: src/Note.svelte:3\n\
         \x20 Framework: svelte\n"
    );

    let (code, stdout, stderr) = browser(&server, &["source", "div.plain"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "No component or source file was found for `div.plain`.\n"
    );

    let (code, stdout, stderr) = browser(&server, &["source", "button.pay", "--debugger"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "No component or source file was found for `button.pay`.\n\
         Event listeners:\n\
         \x20 click: /js/cart.js:5:63\n\
         \x20 keydown: /js/keys.js:12:3\n"
    );
    assert_eq!(
        sent.lock().unwrap()[4]["params"],
        serde_json::json!({ "selector": "button.pay", "debugger": true })
    );
}

#[test]
fn browser_storage_prints_cookies_web_storage_and_indexeddb() {
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        let asked: serde_json::Value = serde_json::from_str(body).unwrap();
        seen.lock().unwrap().push(asked.clone());
        let answer = if asked["params"].get("kind").is_some() {
            serde_json::json!({
                "origin": "http://localhost:5173",
                "capture": "full",
                "redacted": false,
                "http_only_included": true,
                "cookies": {
                    "entries": [
                        {
                            "name": "sid",
                            "value": "s_123",
                            "http_only": true,
                            "secure": true,
                            "same_site": "Lax"
                        }
                    ],
                    "total": 1,
                    "more": false
                },
                "local": {
                    "entries": [
                        { "key": "draft", "value": "hello", "cut": true, "length": 5000 }
                    ],
                    "total": 3,
                    "more": true
                }
            })
        } else {
            serde_json::json!({
                "origin": "http://localhost:5173",
                "capture": "light",
                "redacted": true,
                "http_only_included": false,
                "cookies": {
                    "entries": [
                        { "name": "sid", "value": "[redacted]", "redacted": true }
                    ],
                    "total": 1,
                    "more": false
                },
                "local": {
                    "entries": [
                        { "key": "auth_token", "value": "[redacted]", "redacted": true },
                        { "key": "theme", "value": "dark" }
                    ],
                    "total": 2,
                    "more": false
                },
                "session": { "entries": [], "total": 0, "more": false },
                "indexeddb": {
                    "databases": [
                        {
                            "name": "shop-db",
                            "version": 2,
                            "stores": [
                                { "name": "cart", "count": 3 },
                                { "name": "items", "count": 10 }
                            ]
                        }
                    ],
                    "total": 1,
                    "more": false
                }
            })
        };
        (200, answer.to_string())
    }));

    let (code, stdout, stderr) = browser(&server, &["storage"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Storage of http://localhost:5173 (redacted; HttpOnly cookies need full capture):\n\
         \n\
         Cookies (1):\n\
         \x20 sid = [redacted]\n\
         \n\
         localStorage (2):\n\
         \x20 auth_token = [redacted]\n\
         \x20 theme = dark\n\
         \n\
         sessionStorage (0): none\n\
         \n\
         IndexedDB (1):\n\
         \x20 shop-db v2: cart (3), items (10)\n\
         \n\
         Hidden values are [redacted]. Turn off \"Hide cookie and authorization headers\" (the crossed-out eye icon) in the side panel to show them.\n"
    );
    assert_eq!(
        sent.lock().unwrap()[0],
        serde_json::json!({ "command": "storage", "params": {} })
    );

    let (code, stdout, stderr) = browser(
        &server,
        &[
            "storage",
            "--kind",
            "cookies,local",
            "--grep",
            "s",
            "--limit",
            "1",
            "--tab",
            "7",
        ],
        &[],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Storage of http://localhost:5173:\n\
         \n\
         Cookies (1):\n\
         \x20 sid = s_123  (HttpOnly, Secure, SameSite=Lax)\n\
         \n\
         localStorage (3):\n\
         \x20 draft = hello… (5000 chars)\n\
         \x20 … showing 1 of 3; pass --grep or --limit to narrow.\n"
    );
    assert_eq!(
        sent.lock().unwrap()[1],
        serde_json::json!({
            "command": "storage",
            "tab": "7",
            "params": { "kind": ["cookies", "local"], "grep": "s", "limit": 1 },
        })
    );
}

#[test]
fn browser_upload_sends_the_files_when_the_browser_cannot_read_them() {
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |method, _, body| {
        match method {
            "HEAD" => return (404, String::new()),
            "PUT" => return (201, "{}".to_string()),
            _ => {}
        }
        let asked: serde_json::Value = serde_json::from_str(body).unwrap();
        seen.lock().unwrap().push(asked.clone());
        if asked["params"]["attachments"].is_null() {
            let refusal = serde_json::json!({ "error": "files_needed", "message": "Send them." });
            return (409, refusal.to_string());
        }
        let files = serde_json::json!({ "selector": "#f", "files": [{ "name": "notes.txt" }] });
        (200, files.to_string())
    }));
    let dir = tempdir();
    let file = dir.join("notes.txt");
    std::fs::write(&file, "hello").unwrap();
    let path = file.to_str().unwrap();
    let (code, stdout, stderr) = browser(&server, &["upload", "#f", path], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "Attached 1 file to `#f`: notes.txt.\n");
    let hash = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";
    assert_eq!(
        sent.lock().unwrap()[1]["params"]["attachments"],
        serde_json::json!([{ "name": "notes.txt", "sha256": hash, "media_type": "text/plain" }])
    );
    let uploaded = format!("PUT /api/v1/attachments/{hash}");
    assert!(
        server.requests().iter().any(|r| r.starts_with(&uploaded)),
        "{:?}",
        server.requests()
    );

    // more than a browser takes is refused before anything is uploaded
    let before = server.requests().len();
    std::fs::File::create(&file)
        .unwrap()
        .set_len(20 * 1024 * 1024 + 1)
        .unwrap();
    let (code, _, stderr) = browser(&server, &["upload", "#f", path], &[]);
    assert_eq!(code, 1);
    assert!(stderr.contains("20 MB at most"), "{stderr}");
    assert_eq!(server.requests().len(), before + 1);
}

#[test]
fn browser_actions_and_wait_send_params_and_print_results() {
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        let asked: serde_json::Value = serde_json::from_str(body).unwrap();
        seen.lock().unwrap().push(asked.clone());
        let answer = match asked["command"].as_str().unwrap_or("") {
            "click" => serde_json::json!({
                "selector": "button.delete",
                "matches": 1,
                "button": "left",
                "clicks": 1,
                "text": "Delete",
                "dialog": { "type": "confirm", "message": "Delete item?" }
            }),
            "type" => serde_json::json!({
                "selector": "input#email",
                "length": 16,
                "cleared": true,
                "submitted": true
            }),
            "press" => serde_json::json!({ "key": "Control+k", "selector": "input.search" }),
            "select" => serde_json::json!({
                "selector": "select#plan",
                "selected": [{ "value": "pro", "label": "Pro Plan", "index": 1 }]
            }),
            "upload" => serde_json::json!({
                "selector": "input[type=file]",
                "files": [{ "name": "notes.txt", "size": 5, "type": "text/plain" }]
            }),
            "drag" => serde_json::json!({ "source": ".card", "target": ".done", "html5": true }),
            "dialog" => serde_json::json!({
                "handled": true,
                "action": asked["params"]["action"],
                "type": "confirm",
                "message": "Delete item?"
            }),
            "wait" => {
                let matched = asked["params"]["text"].as_str() != Some("never");
                serde_json::json!({
                    "matched": matched,
                    "elapsed_ms": 42,
                    "selector": asked["params"]["selector"],
                    "text": asked["params"]["text"],
                    "visible": asked["params"]["visible"] == true,
                    "gone": asked["params"]["gone"] == true,
                })
            }
            _ => serde_json::json!({}),
        };
        (200, answer.to_string())
    }));

    let (code, stdout, stderr) = browser(
        &server,
        &["click", "button.delete", "--modifiers", "Shift"],
        &[],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Clicked `button.delete` (\"Delete\").\n\
         A confirm dialog opened: \"Delete item?\"\n\
         Answer it with `pinrail browser dialog accept` or `pinrail browser dialog dismiss`.\n"
    );

    let (code, stdout, stderr) = browser(
        &server,
        &[
            "type",
            "input#email",
            "alex@example.com",
            "--clear",
            "--submit",
        ],
        &[],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Typed 16 characters into `input#email` (cleared first, pressed Enter).\n"
    );

    let (code, stdout, stderr) = browser(
        &server,
        &["press", "Control+k", "--selector", "input.search"],
        &[],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "Pressed `Control+k` on `input.search`.\n");

    let (code, stdout, stderr) = browser(
        &server,
        &["select", "select#plan", "Pro Plan", "--by", "label"],
        &[],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "Selected \"Pro Plan\" (pro) in `select#plan`.\n");

    // upload resolves existing files and rejects missing paths before talking to the server
    let dir = tempdir();
    let file = dir.join("notes.txt");
    std::fs::write(&file, "hello").unwrap();
    let (code, stdout, stderr) = browser(
        &server,
        &["upload", "input[type=file]", file.to_str().unwrap()],
        &[],
    );
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Attached 1 file to `input[type=file]`: notes.txt.\n"
    );

    let missing = dir.join("does-not-exist.txt");
    let (code, _, stderr) = browser(
        &server,
        &["upload", "input[type=file]", missing.to_str().unwrap()],
        &[],
    );
    assert_eq!(code, 1);
    assert!(stderr.contains("not an existing file"), "{stderr}");

    let (code, stdout, stderr) = browser(&server, &["drag", ".card", ".done", "--steps", "5"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "Dragged `.card` to `.done` (HTML5 drag).\n");

    let (code, stdout, stderr) = browser(&server, &["dialog", "accept"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "Accepted confirm dialog (\"Delete item?\").\n");

    let (code, _, stderr) = browser(&server, &["dialog", "dismiss", "--text", "nope"], &[]);
    assert_eq!(code, 1);
    assert!(stderr.contains("--text applies only"), "{stderr}");

    let (code, stdout, stderr) = browser(&server, &["wait", ".toast", "--text", "Saved"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.starts_with("Matched `.toast` containing \"Saved\" to appear in "),
        "{stdout}"
    );

    let (code, _, stderr) = browser(&server, &["wait", "--text", "never", "--timeout", "0"], &[]);
    assert_eq!(code, 4, "{stderr}");
    assert!(stderr.contains("timed out"), "{stderr}");

    let recorded = sent.lock().unwrap();
    assert_eq!(
        recorded[0]["params"]["modifiers"],
        serde_json::json!(["Shift"])
    );
    assert_eq!(recorded[3]["params"]["by"], "label");
    assert_eq!(
        recorded[4]["params"]["files"],
        serde_json::json!([std::path::absolute(&file).unwrap().display().to_string()])
    );
    assert_eq!(recorded[5]["params"]["steps"], 5);
}

#[test]
fn browser_reload_prints_the_errors_the_page_logged() {
    let server = MockServer::start(Box::new(|_, _, body| {
        let asked: serde_json::Value = serde_json::from_str(body).unwrap();
        let reloaded = if asked["params"]["wait"] == true {
            serde_json::json!({
                "reloaded": true, "loaded": true, "cursor": "c_9",
                "errors": [{ "kind": "console", "level": "error", "text": "price is missing" }],
                "failed_requests": [
                    { "id": "r_4", "method": "GET", "url": "http://localhost:5173/prices.json",
                      "status": 404, "type": "fetch", "duration_ms": 3 },
                ],
            })
        } else {
            serde_json::json!({ "reloaded": true })
        };
        (200, reloaded.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["reload"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "Reloading the tab.\n");
    let (code, stdout, stderr) = browser(&server, &["reload", "--wait", "--hard"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Reloaded the tab, and the page finished loading.\n\
         1 error was logged:\n\
         - error  price is missing\n\
         1 request failed:\n\
         - r_4  GET  http://localhost:5173/prices.json  404  fetch  3 ms\n\
         Next: pinrail browser console --since c_9\n"
    );
}

#[test]
fn browser_picks_prints_the_last_batch_with_comments_components_and_screenshots() {
    let paths = Arc::new(Mutex::new(Vec::new()));
    let seen = paths.clone();
    let server = MockServer::start(Box::new(move |_, path, _| {
        seen.lock().unwrap().push(path.to_string());
        let picks = serde_json::json!({ "dropped": 0, "picks": [
            { "id": "pk_1", "batch": 1, "number": 1, "kind": "element",
              "selector": "form.settings button.save", "comment": "Make it the primary style",
              "tag": "button", "classes": ["save"], "text": "Save changes",
              "component": { "framework": "react", "names": ["SaveButton", "SettingsForm"],
                             "file": "/src/SaveButton.tsx", "line": 12, "column": 5 },
              "rect": { "x": 40, "y": 300, "width": 112, "height": 31 },
              "styles": { "display": "inline-block", "color": "rgb(0, 0, 0)" },
              "html": "<button class=\"save\">Save changes</button>",
              "page": { "url": "http://localhost:5173/settings", "title": "Settings" },
              "screenshot": "/files/pick-1.png",
              "checked": { "at": "2026-11-28T12:00:00Z", "screenshot": "/files/pick-1-again.png", "lost": false } },
            { "id": "pk_2", "batch": 1, "number": 3, "kind": "region",
              "rect": { "x": 820, "y": 140, "width": 310, "height": 48 },
              "elements": [{ "selector": "input.search" }, { "selector": "div.filters" }],
              "page": { "url": "http://localhost:5173/settings", "title": "Settings" } },
        ] });
        (200, picks.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["picks"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "2 picks on Settings (http://localhost:5173/settings):\n\
         \n\
         1. form.settings button.save\n\
         \x20  The person said: Make it the primary style\n\
         \x20  <button class=\"save\"> \"Save changes\", 112×31 at (40, 300)\n\
         \x20  Component: SaveButton in SettingsForm, /src/SaveButton.tsx:12:5\n\
         \x20  Styles: display: inline-block; color: rgb(0, 0, 0)\n\
         \x20  HTML: <button class=\"save\">Save changes</button>\n\
         \x20  Screenshot as sent: /files/pick-1.png\n\
         \x20  Checked again: /files/pick-1-again.png\n\
         \n\
         3. Region 310×48 at (820, 140), around input.search, div.filters\n\
         \n\
         The person may have changed the page since: pinrail browser dom <selector> shows it now.\n"
    );
    let (_, _, _) = browser(&server, &["picks", "--all"], &[]);
    let paths = paths.lock().unwrap();
    assert!(paths[0].ends_with("/browser/picks"), "{paths:?}");
    assert!(paths[1].ends_with("/browser/picks?all=true"), "{paths:?}");
}

#[test]
fn browser_picks_with_a_number_finds_a_pick_of_an_earlier_message() {
    let paths = Arc::new(Mutex::new(Vec::new()));
    let seen = paths.clone();
    let server = MockServer::start(Box::new(move |_, path, _| {
        seen.lock().unwrap().push(path.to_string());
        let picks = serde_json::json!({ "dropped": 0, "next": 3, "picks": [
            { "id": "pk_1", "batch": 1, "number": 1, "kind": "element", "selector": "h1.title",
              "page": { "url": "http://localhost:5173/", "title": "Home" } },
            { "id": "pk_2", "batch": 2, "number": 2, "kind": "element", "selector": "button.save",
              "page": { "url": "http://localhost:5173/", "title": "Home" } },
        ] });
        (200, picks.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["picks", "1"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert!(stdout.contains("1. h1.title"), "{stdout}");
    assert!(!stdout.contains("button.save"), "{stdout}");
    assert!(paths.lock().unwrap()[0].ends_with("/browser/picks?all=true"));
}

#[test]
fn browser_picks_groups_picks_by_page_when_they_span_several_tabs() {
    let server = MockServer::start(Box::new(|_, _, _| {
        let picks = serde_json::json!({ "dropped": 0, "picks": [
            { "id": "pk_1", "batch": 1, "number": 1, "kind": "element", "tab_id": 10,
              "selector": "button.save", "tag": "button", "classes": ["save"], "text": "Save",
              "rect": { "x": 10, "y": 20, "width": 80, "height": 30 },
              "styles": {}, "html": "<button class=\"save\">Save</button>",
              "page": { "url": "http://localhost:5173/settings", "title": "Settings" },
              "screenshot": "/files/pick-1.png" },
            { "id": "pk_2", "batch": 1, "number": 2, "kind": "element", "tab_id": 22,
              "selector": "button.pay", "tag": "button", "classes": ["pay"], "text": "Pay",
              "rect": { "x": 40, "y": 50, "width": 90, "height": 32 },
              "styles": {}, "html": "<button class=\"pay\">Pay</button>",
              "page": { "url": "http://localhost:5173/checkout", "title": "Checkout" },
              "screenshot": "/files/pick-2.png" },
            { "id": "pk_3", "batch": 1, "number": 3, "kind": "element", "tab_id": 10,
              "selector": "input.search", "tag": "input", "classes": ["search"], "text": "",
              "rect": { "x": 10, "y": 80, "width": 200, "height": 28 },
              "styles": {}, "html": "<input class=\"search\">",
              "page": { "url": "http://localhost:5173/settings", "title": "Settings" },
              "screenshot": "/files/pick-3.png" },
        ] });
        (200, picks.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["picks"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "3 picks across 2 pages:\n\
         \n\
         On Settings (http://localhost:5173/settings), tab 10:\n\
         \n\
         1. button.save\n\
         \x20  <button class=\"save\"> \"Save\", 80×30 at (10, 20)\n\
         \x20  HTML: <button class=\"save\">Save</button>\n\
         \x20  Screenshot as sent: /files/pick-1.png\n\
         \n\
         3. input.search\n\
         \x20  <input class=\"search\">, 200×28 at (10, 80)\n\
         \x20  HTML: <input class=\"search\">\n\
         \x20  Screenshot as sent: /files/pick-3.png\n\
         \n\
         On Checkout (http://localhost:5173/checkout), tab 22:\n\
         \n\
         2. button.pay\n\
         \x20  <button class=\"pay\"> \"Pay\", 90×32 at (40, 50)\n\
         \x20  HTML: <button class=\"pay\">Pay</button>\n\
         \x20  Screenshot as sent: /files/pick-2.png\n\
         \n\
         The person may have changed the page since: pinrail browser dom <selector> shows it now.\n"
    );
}

#[test]
fn browser_picks_says_when_the_person_sent_none() {
    let server = MockServer::start(Box::new(|_, _, _| {
        (200, r#"{"picks":[],"dropped":0}"#.to_string())
    }));
    let (code, stdout, _) = browser(&server, &["picks"], &[]);
    assert_eq!(code, 0);
    assert_eq!(
        stdout,
        "The person has sent no picks to this session. They pick elements with the Pinrail browser extension.\n"
    );
}

#[test]
fn browser_eval_prints_the_value_as_json_or_what_the_page_threw() {
    let server = MockServer::start(Box::new(|_, _, body| {
        let asked: serde_json::Value = serde_json::from_str(body).unwrap();
        let answer = if asked["params"]["expression"] == "boom()" {
            serde_json::json!({ "threw": "ReferenceError: boom is not defined" })
        } else {
            serde_json::json!({ "type": "object", "value": { "items": 2 } })
        };
        (200, answer.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["eval", "cart()"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "{\n  \"items\": 2\n}\n");
    let (_, stdout, _) = browser(&server, &["eval", "boom()"], &[]);
    assert_eq!(
        stdout,
        "The expression threw:\nReferenceError: boom is not defined\n"
    );
}

#[test]
fn browser_frames_prints_a_sockets_messages_and_the_next_cursor() {
    let server = MockServer::start(Box::new(|_, path, _| {
        assert!(
            path.contains("/browser/network/r_4/frames?") && path.contains("after=f_10"),
            "{path}"
        );
        let listed = serde_json::json!({
            "tab": { "id": "7", "url": "http://localhost:5190/live", "title": "Live" },
            "request": { "id": "r_4", "url": "ws://localhost:5190/socket", "type": "websocket" },
            "capture": "full",
            "frames": [
                { "seq": 11, "direction": "sent", "at": 0, "opcode": 1, "text": "{\"op\":\"join\"}" },
                { "seq": 12, "direction": "received", "at": 0, "opcode": 1, "text": "{\"price\": 12," },
                { "seq": 13, "direction": "received", "at": 0, "opcode": 2, "bytes": 2048 },
            ],
            "cursor": "f_13", "more": false, "earlier": 0, "dropped": 0,
        });
        (200, listed.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["frames", "r_4", "--since", "f_10"], &[]);
    assert_eq!(code, 0, "{stderr}");
    let lines: Vec<&str> = stdout.lines().collect();
    assert_eq!(lines[0], "3 messages of r_4 ws://localhost:5190/socket:");
    assert!(
        lines[1].starts_with("- 11  sent    ") && lines[1].ends_with("  {\"op\":\"join\"}"),
        "{stdout}"
    );
    assert!(
        lines[2].starts_with("- 12  received") && lines[2].ends_with("  {\"price\": 12,"),
        "{stdout}"
    );
    assert!(lines[3].ends_with("  binary data, 2.0 kB"), "{stdout}");
    assert_eq!(lines[4], "Next: pinrail browser frames r_4 --since f_13");
}

#[test]
fn browser_frames_says_that_light_capture_keeps_no_messages() {
    let server = MockServer::start(Box::new(|_, _, _| {
        let listed = serde_json::json!({
            "tab": { "id": "7", "url": "http://localhost:5190/live", "title": "Live" },
            "request": { "id": "r_4", "url": "ws://localhost:5190/socket", "type": "websocket" },
            "capture": "light",
            "frames": [], "cursor": "f_0", "more": false, "earlier": 0, "dropped": 0,
        });
        (200, listed.to_string())
    }));
    let (code, stdout, _) = browser(&server, &["frames", "r_4"], &[]);
    assert_eq!(code, 0);
    assert!(stdout.contains("in full capture only"), "{stdout}");
}

#[test]
fn browser_eval_reads_the_script_from_a_file_or_stdin() {
    let server = MockServer::start(Box::new(|_, _, body| {
        let asked: serde_json::Value = serde_json::from_str(body).unwrap();
        // the script comes back as the value, to show what was sent
        let answer =
            serde_json::json!({ "type": "string", "value": asked["params"]["expression"] });
        (200, answer.to_string())
    }));
    let script = "const items = document.querySelectorAll(\"li\");\nitems.length;\n";
    let file = std::env::temp_dir().join(format!("probe-{}.js", std::process::id()));
    std::fs::write(&file, script).unwrap();
    let (code, stdout, stderr) = browser(&server, &["eval", "--file", file.to_str().unwrap()], &[]);
    std::fs::remove_file(&file).unwrap();
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        format!("{}\n", serde_json::to_string_pretty(script).unwrap())
    );

    let mut child = pinrail()
        .args(["browser", "eval", "-"])
        .env("PINRAIL_JSON", "0")
        .env("PINRAIL_URL", &server.url)
        .env("CLAUDECODE", "1")
        .env("CLAUDE_CODE_SESSION_ID", "c-1")
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(script.as_bytes())
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert_eq!(
        String::from_utf8_lossy(&out.stdout),
        format!("{}\n", serde_json::to_string_pretty(script).unwrap())
    );
}

#[test]
fn browser_console_says_what_other_extensions_logged_and_shows_it_when_asked() {
    let paths = Arc::new(Mutex::new(Vec::new()));
    let seen = paths.clone();
    let server = MockServer::start(Box::new(move |_, path, _| {
        seen.lock().unwrap().push(path.to_string());
        let listed = serde_json::json!({
            "entries": [{ "seq": 1, "level": "error", "text": "save failed" }],
            "cursor": "c_1", "from_extensions": 18,
            "tab": { "id": "7", "url": "http://localhost:4321/", "title": "Shop" },
        });
        (200, listed.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["console"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.contains(
            "18 messages of the browser's other extensions are left out; --extensions shows them."
        ),
        "{stdout}"
    );
    browser(&server, &["console", "--extensions"], &[]);
    let paths = paths.lock().unwrap();
    assert!(!paths[0].contains("extensions"), "{paths:?}");
    assert!(paths[1].contains("extensions=true"), "{paths:?}");
}

#[test]
fn a_prompt_hook_prints_additional_context_when_the_core_returns_it() {
    let seen = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let got = seen.clone();
    let mode = Arc::new(Mutex::new("context"));
    let current = mode.clone();
    let server = MockServer::start(Box::new(move |method, path, body| {
        assert_eq!(method, "POST");
        assert!(path.ends_with("/reports"), "{path}");
        got.lock()
            .unwrap()
            .push(serde_json::from_str(body).unwrap());
        match *current.lock().unwrap() {
            "context" => (
                200,
                serde_json::json!({
                    "additional_context": "Sent from the shared tab \"Shop\" (http://localhost:5173/; read only, light capture)."
                })
                .to_string(),
            ),
            "empty" => (204, String::new()),
            _ => (500, r#"{"error":"internal"}"#.to_string()),
        }
    }));
    let env = [
        ("PINRAIL_URL", server.url.as_str()),
        ("CLAUDE_CODE_SESSION_ID", HOOK_SESSION),
    ];
    let input = hook_input("claude-code", "prompt");

    // 200 with additional_context -> prints Claude Code hookSpecificOutput JSON
    let (code, printed, _) = hook(&["claude-code", "prompt"], &input, &env);
    assert_eq!(code, 0);
    let parsed: serde_json::Value = serde_json::from_str(&printed).expect(&printed);
    assert_eq!(
        parsed,
        serde_json::json!({
            "hookSpecificOutput": {
                "hookEventName": "UserPromptSubmit",
                "additionalContext": "Sent from the shared tab \"Shop\" (http://localhost:5173/; read only, light capture)."
            }
        })
    );
    assert_eq!(seen.lock().unwrap()[0]["accepts_context"], true);

    // 204 -> prints nothing
    *mode.lock().unwrap() = "empty";
    let (code, printed, _) = hook(&["claude-code", "prompt"], &input, &env);
    assert_eq!(code, 0);
    assert_eq!(printed, "");

    // server error -> still exits 0 quietly
    *mode.lock().unwrap() = "error";
    let (code, printed, _) = hook(&["claude-code", "prompt"], &input, &env);
    assert_eq!(code, 0);
    assert_eq!(printed, "");
}

#[test]
fn status_prints_browser_notice_when_present() {
    let server = MockServer::start(Box::new(|method, path, _| {
        assert_eq!(method, "POST");
        assert!(path.ends_with("/status"), "{path}");
        (
            200,
            serde_json::json!({
                "stage": { "text": "Fix spacing" },
                "messages": [],
                "browser_notice": "Shared tab \"Shop\" (http://localhost:5173/; read only, light capture)."
            })
            .to_string(),
        )
    }));
    let out = pinrail()
        .args(["status", "Checking"])
        .env("PINRAIL_URL", &server.url)
        .env("PINRAIL_JSON", "0")
        .env("CLAUDECODE", "1")
        .env("CLAUDE_CODE_SESSION_ID", "s-notice")
        .current_dir(std::env::temp_dir())
        .output()
        .unwrap();
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8_lossy(&out.stdout);
    assert!(
        stdout.contains("Shared tab \"Shop\" (http://localhost:5173/; read only, light capture)."),
        "{stdout}"
    );
}

#[test]
fn browser_replay_prints_the_steps_with_the_errors_and_failed_requests_between_them() {
    // 2026-12-10 12:00:00 UTC, and the seconds after it
    let at = |second: i64| 1_796_904_000_000 + second * 1000;
    let server = MockServer::start(Box::new(move |method, path, body| {
        if method == "POST" && path.ends_with("/browser/commands") {
            let asked: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(asked["command"], "replay");
            assert_eq!(asked["params"], serde_json::json!({ "last_ms": 90000 }));
            let answer = serde_json::json!({
                "from": at(0), "to": at(90), "marked": true,
                "steps": [
                    { "at": at(10), "kind": "type", "selector": "input#email", "label": "Email",
                      "text": "alex@example.com", "chars": 16, "url": "http://localhost:5173/", "shot": null },
                    { "at": at(12), "kind": "click", "selector": "button.save", "label": "Save",
                      "url": "http://localhost:5173/", "shot": "/9j/4A==", "before": "/9j/4A==" },
                    { "at": at(20), "kind": "type", "selector": "input#password", "label": "Password",
                      "chars": 9, "url": "http://localhost:5173/", "shot": null },
                ],
            });
            return (200, answer.to_string());
        }
        if path.contains("/browser/console?") {
            assert!(path.contains("level=error%2Cwarn"), "{path}");
            let listed = serde_json::json!({
                "tab": { "id": "7", "url": "http://localhost:5173/", "title": "Shop" },
                "entries": [
                    { "at": at(-30), "kind": "console", "level": "error", "text": "Before the window" },
                    { "at": at(13), "kind": "console", "level": "error", "text": "TypeError: user is undefined\n    at save" },
                ],
            });
            return (200, listed.to_string());
        }
        assert!(
            path.contains("/browser/network?") && path.contains("failed=true"),
            "{path}"
        );
        let listed = serde_json::json!({
            "tab": { "id": "7", "url": "http://localhost:5173/", "title": "Shop" },
            "requests": [
                { "id": "r_4", "at": at(12), "method": "POST", "url": "http://localhost:5173/api/save",
                  "status": 500, "type": "fetch" },
                { "id": "r_5", "at": at(14), "method": "GET", "url": "http://localhost:5173/account",
                  "failed": "net::ERR_ABORTED", "type": "document" },
            ],
        });
        (200, listed.to_string())
    }));
    let folder = std::env::temp_dir().join(format!("pinrail-replay-test-{}", std::process::id()));
    let (code, stdout, stderr) = browser(
        &server,
        &["replay", "--last", "90s", "--out", folder.to_str().unwrap()],
        &[("TZ", "UTC")],
    );
    assert_eq!(code, 0, "{stderr}");
    let shot = folder.join("02-click.jpg");
    assert_eq!(std::fs::read(&shot).unwrap(), vec![0xff, 0xd8, 0xff, 0xe0]);
    let before = folder.join("02-click-before.jpg");
    assert_eq!(
        std::fs::read(&before).unwrap(),
        vec![0xff, 0xd8, 0xff, 0xe0]
    );
    assert_eq!(
        stdout,
        format!(
            "What the person did in the shared tab from 12:00:00 to 12:01:30, before the person's last message from the side panel:\n\
             12:00:10  Typed \"alex@example.com\" into `input#email` \"Email\"\n\
             12:00:12  Clicked `button.save` \"Save\"\n\
             \x20         Screenshot before: {}\n\
             \x20         Screenshot after: {}\n\
             12:00:12  Request r_4 POST /api/save answered 500\n\
             12:00:13  Console error: TypeError: user is undefined\n\
             12:00:14  Request r_5 GET /account failed: net::ERR_ABORTED\n\
             12:00:20  Typed 9 characters into `input#password` \"Password\"\n\
             Read a request in full with `pinrail browser request <id>`, and the whole console with `pinrail browser console`.\n",
            before.display(),
            shot.display()
        )
    );
    std::fs::remove_dir_all(&folder).ok();

    let (code, _, stderr) = browser(&server, &["replay", "--last", "10m"], &[]);
    assert_eq!(code, 1, "{stderr}");
    assert!(stderr.contains("5 minutes at most"), "{stderr}");
}

#[test]
fn browser_recording_prints_the_steps_with_the_errors_of_the_shared_tab() {
    // 2026-12-10 12:00:00 UTC, and the seconds after it
    let at = |second: i64| 1_796_904_000_000 + second * 1000;
    let recording = serde_json::json!({
        "number": 2, "tab_id": 7, "started_at": at(0), "ended_at": at(40),
        "page": { "url": "http://localhost:5173/", "title": "Shop" },
        "steps": [
            { "at": at(10), "kind": "click", "selector": "button.save", "label": "Save",
              "url": "http://localhost:5173/", "shot": "/files/rec-2-01-click.jpg",
              "before": "/files/rec-2-01-click-before.jpg" },
        ],
    });
    let shared = recording.clone();
    let server = MockServer::start(Box::new(move |_method, path, _body| {
        if path.contains("/browser/recordings") {
            assert!(path.ends_with("/browser/recordings?number=2"), "{path}");
            return (200, shared.to_string());
        }
        assert!(path.contains("tab=7"), "{path}");
        if path.contains("/browser/console?") {
            let listed = serde_json::json!({
                "tab": { "id": "7", "url": "http://localhost:5173/", "title": "Shop" },
                "entries": [
                    { "at": at(11), "kind": "console", "level": "error", "text": "TypeError: user is undefined" },
                    { "at": at(50), "kind": "console", "level": "error", "text": "After the recording" },
                ],
            });
            return (200, listed.to_string());
        }
        let listed = serde_json::json!({
            "tab": { "id": "7", "url": "http://localhost:5173/", "title": "Shop" },
            "requests": [
                { "id": "r_4", "at": at(10), "method": "POST", "url": "http://localhost:5173/api/save",
                  "status": 500, "type": "fetch" },
            ],
        });
        (200, listed.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["recording", "2"], &[("TZ", "UTC")]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Recording 2: what the person did in the tab \"Shop\" (http://localhost:5173/) from 12:00:00 to 12:00:40:\n\
         12:00:10  Clicked `button.save` \"Save\"\n\
         \x20         Screenshot before: /files/rec-2-01-click-before.jpg\n\
         \x20         Screenshot after: /files/rec-2-01-click.jpg\n\
         12:00:10  Request r_4 POST /api/save answered 500\n\
         12:00:11  Console error: TypeError: user is undefined\n\
         Read a request in full with `pinrail browser request <id>`, and the whole console with `pinrail browser console`.\n"
    );

    // a tab not shared with the session has no console messages or requests to add
    let server = MockServer::start(Box::new(move |_method, path, _body| {
        if path.contains("/browser/recordings") {
            return (200, recording.to_string());
        }
        (409, serde_json::json!({ "error": { "code": "no_shared_tab", "message": "No tab is shared" } }).to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["recording"], &[("TZ", "UTC")]);
    assert_eq!(code, 0, "{stderr}");
    assert!(
        stdout.contains("12:00:10  Clicked `button.save` \"Save\"\n"),
        "{stdout}"
    );
    assert!(
        stdout.ends_with("The tab is not shared with this session, so the recording has no console messages or requests.\n"),
        "{stdout}"
    );
}

#[test]
fn browser_dom_and_eval_save_all_of_the_html_or_value_to_a_file_with_out() {
    let server = MockServer::start(Box::new(|_, _, body| {
        let asked: serde_json::Value = serde_json::from_str(body).unwrap();
        // the extension sends all of it only when asked to
        assert_eq!(asked["params"]["full"], true, "{asked}");
        let answer = if asked["command"] == "dom" {
            serde_json::json!({ "selector": "main", "matches": 1, "html": "<main>öffnen</main>",
                "cut": false, "length": 19 })
        } else {
            serde_json::json!({ "type": "object", "text": "{\"items\":", "cut": true, "length": 9000000 })
        };
        (200, answer.to_string())
    }));
    let dir = std::env::temp_dir().join(format!("saved-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let page = dir.join("page.html");
    let args = ["dom", "main", "--html", "--out", page.to_str().unwrap()];
    let (code, stdout, stderr) = browser(&server, &args, &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        std::fs::read_to_string(&page).unwrap(),
        "<main>öffnen</main>"
    );
    assert_eq!(
        stdout,
        format!("The HTML is saved to {} (19 characters).\n", page.display())
    );

    let value = dir.join("value.json");
    let args = ["eval", "cart()", "--out", value.to_str().unwrap()];
    let (code, stdout, stderr) = browser(&server, &args, &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(std::fs::read_to_string(&value).unwrap(), "{\"items\":");
    assert_eq!(
        stdout,
        format!(
            "The value has 9000000 characters, too many for one answer: the first 9 are saved to {}.\n",
            value.display()
        )
    );
    std::fs::remove_dir_all(&dir).unwrap();
}

#[test]
fn browser_open_prints_the_new_tab_and_capture_and_close_act_on_it() {
    let server = MockServer::start(Box::new(|_, _, body| {
        let asked: serde_json::Value = serde_json::from_str(body).unwrap();
        let answer = match asked["command"].as_str() {
            Some("open") => {
                assert_eq!(asked["params"]["url"], "http://localhost:5173/");
                serde_json::json!({ "tab": 12, "url": "http://localhost:5173/", "capture": "light" })
            }
            Some("capture") => {
                assert_eq!(asked["params"]["full"], true);
                serde_json::json!({ "tab": 12, "capture": "full" })
            }
            _ => {
                assert_eq!(asked["tab"], "12");
                serde_json::json!({ "tab": 12 })
            }
        };
        (200, answer.to_string())
    }));
    let (code, stdout, stderr) = browser(&server, &["open", "http://localhost:5173/"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(
        stdout,
        "Opened tab 12 at http://localhost:5173/. It is shared with this session, with actions \
         allowed and light capture: pass --tab 12 to the other commands, and close it with \
         pinrail browser close --tab 12 when you are done.\n"
    );
    let (code, stdout, stderr) = browser(&server, &["capture", "full", "--tab", "12"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "Tab 12 now uses full capture.\n");
    let (code, stdout, stderr) = browser(&server, &["close", "--tab", "12"], &[]);
    assert_eq!(code, 0, "{stderr}");
    assert_eq!(stdout, "Closed tab 12.\n");
}

#[test]
fn an_agent_names_the_session_it_started_by_its_handle() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("POST", "/api/v1/runs") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(body["handle"], "tests");
            (
                201,
                r#"{"run":{"id":"run_1","agent":"codex","state":"running","folder":"/w"},
                    "session":{"agent":"codex","id":"ses_2"},"handle":"tests"}"#
                    .into(),
            )
        }
        ("GET", "/api/v1/sessions/claude-code/c-1/handles/tests") => (
            200,
            r#"{"agent":"codex","id":"ses_2","handle":"tests","run":"run_1"}"#.into(),
        ),
        ("GET", "/api/v1/sessions/claude-code/c-1/handles/lint") => (
            404,
            r#"{"error":"not_found","message":"a session with the handle lint"}"#.into(),
        ),
        ("POST", "/api/v1/sessions/codex/ses_2/messages") => {
            (201, r#"{"id": 3, "text": "Add a test"}"#.into())
        }
        ("GET", "/api/v1/runs/run_1/output?lines=20") => (200, r#"{"text":"done\n"}"#.into()),
        ("POST", "/api/v1/runs/run_1/stop") => (202, "{}".into()),
        other => panic!("unexpected {other:?}"),
    }));
    let data = data_dir_with_token("tok");
    let run = |args: &[&str]| {
        pinrail()
            .args(args)
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .output()
            .unwrap()
    };
    let ok = |args: &[&str]| {
        let out = run(args);
        assert_eq!(
            out.status.code(),
            Some(0),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8(out.stdout).unwrap()
    };
    let started = ok(&["start", "codex", "--folder", "/", "--handle", "tests"]);
    assert!(started.contains("Handle: tests\n"), "{started}");
    assert!(
        started.contains("pinrail send tests \"<message>\""),
        "{started}"
    );
    ok(&["send", "tests", "Add a test"]);
    assert_eq!(ok(&["output", "tests"]), "done\n");
    ok(&["stop", "tests"]);

    let refused = run(&["send", "lint", "Add a test"]);
    assert_eq!(refused.status.code(), Some(1));
    let stderr = String::from_utf8_lossy(&refused.stderr);
    assert!(
        stderr.contains("no session that this agent started has the handle lint"),
        "{stderr}"
    );
}

#[test]
fn send_reaches_several_sessions_and_reports_each() {
    let server = MockServer::start(Box::new(|method, path, body| {
        let handle = |id: &str| format!(r#"{{"agent":"codex","id":"{id}","relation":"child"}}"#);
        match (method, path) {
            ("GET", "/api/v1/sessions/claude-code/c-1/handles/api") => (200, handle("ses_1")),
            ("GET", "/api/v1/sessions/claude-code/c-1/handles/web") => (200, handle("ses_2")),
            ("GET", "/api/v1/sessions/claude-code/c-1/handles/gone") => {
                (404, r#"{"error":"not_found","message":"none"}"#.into())
            }
            ("GET", "/api/v1/runs?state=live&children_of=claude-code%2Fc-1") => (
                200,
                r#"{"runs":[{"handle":"api","session":{"id":"ses_1"}},
                            {"handle":"web","session":{"id":"ses_2"}}]}"#
                    .into(),
            ),
            ("POST", "/api/v1/sessions/codex/ses_1/messages") => {
                let body: serde_json::Value = serde_json::from_str(body).unwrap();
                assert_eq!(body["text"], "Pause");
                (201, r#"{"id": 3}"#.into())
            }
            ("POST", "/api/v1/sessions/codex/ses_2/messages") => (201, r#"{"id": 4}"#.into()),
            other => panic!("unexpected {other:?}"),
        }
    }));
    let data = data_dir_with_token("tok");
    let send = |args: &[&str]| {
        let out = pinrail()
            .arg("send")
            .args(args)
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .output()
            .unwrap();
        (out.status.code(), String::from_utf8(out.stdout).unwrap())
    };
    let both = "Sent message 3 to api.\nSent message 4 to web.\n".to_string();
    assert_eq!(send(&["--mine", "Pause"]), (Some(0), both.clone()));
    // a session named twice gets it once
    assert_eq!(send(&["--to", "api,web,api", "Pause"]), (Some(0), both));
    // the others get it when one is not found
    let (code, printed) = send(&["--to", "gone,web", "Pause"]);
    assert_eq!(code, Some(1));
    assert!(
        printed.starts_with("Not sent to gone: no session"),
        "{printed}"
    );
    assert!(printed.ends_with("Sent message 4 to web.\n"), "{printed}");
    assert_eq!(send(&["--mine", "api", "Pause"]).0, Some(1));
}

#[test]
fn a_status_prints_what_the_person_wrote_to_the_agents_it_started() {
    let server = MockServer::start(Box::new(|_, path, body| {
        if path.ends_with("/messages/ack") {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(body, serde_json::json!({"ids": [7], "child_ids": [9]}));
            return (204, String::new());
        }
        (
            200,
            r#"{"stage": null,
                "messages": [{"id": 7, "text": "Pause", "sent_by": "ana", "sent_at": "2026-12-06T18:40:00Z",
                  "also_to": [{"id": "ses_1", "name": "Fix it", "handle": "api"}, {"id": "ses_2", "name": "Docs", "handle": null}]}],
                "child_messages": [{"id": 9, "text": "Use port 4000", "sent_at": "2026-12-06T18:41:00Z",
                  "session": {"id": "ses_1", "name": "Fix it", "handle": "api"}}]}"#
                .into(),
        )
    }));
    let out = pinrail()
        .args(["status", "Working"])
        .env("PINRAIL_JSON", "0")
        .env("PINRAIL_URL", &server.url)
        .env("CLAUDECODE", "1")
        .env("CLAUDE_CODE_SESSION_ID", "c-1")
        .env("TZ", "UTC")
        .output()
        .unwrap();
    let printed = String::from_utf8(out.stdout).unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(String::from_utf8(out.stderr).unwrap(), "");
    assert!(
        printed.contains("It was also sent to api, Docs: do not pass it on to them.\nPause\n"),
        "{printed}"
    );
    assert!(
        printed.contains("The person wrote to api (ses_1), an agent this session started,"),
        "{printed}"
    );
    assert!(
        printed.ends_with("only for you to know:\nUse port 4000\n"),
        "{printed}"
    );
}

#[test]
fn an_agent_writes_to_a_sibling_by_its_handle_but_does_not_control_it() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("GET", "/api/v1/sessions/claude-code/c-1/handles/art") => (
            200,
            r#"{"agent":"codex","id":"ses_2","handle":"art","run":"run_1","relation":"sibling"}"#
                .into(),
        ),
        ("GET", "/api/v1/sessions/claude-code/c-1/handles/parent") => (
            200,
            r#"{"agent":"codex","id":"ses_1","handle":"parent","run":null,"relation":"parent"}"#
                .into(),
        ),
        ("POST", "/api/v1/sessions/codex/ses_1/messages")
        | ("POST", "/api/v1/sessions/codex/ses_2/messages") => {
            (201, r#"{"id": 3, "text": "Hello"}"#.into())
        }
        ("GET", "/api/v1/sessions/codex/ses_2?parts=statuses%2Citems%2Cmessages") => {
            (200, THREAD.into())
        }
        ("POST", "/api/v1/runs") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(body["handle_private"], true);
            (
                201,
                r#"{"run":{"id":"run_3","agent":"codex","state":"running","folder":"/w"},
                    "session":{"agent":"codex","id":"ses_3"},"handle":"audit"}"#
                    .into(),
            )
        }
        other => panic!("unexpected {other:?}"),
    }));
    let data = data_dir_with_token("tok");
    let run = |args: &[&str]| {
        let out = pinrail()
            .args(args)
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .output()
            .unwrap();
        (out.status.code(), String::from_utf8(out.stderr).unwrap())
    };
    for args in [
        &["send", "art", "Hello"][..],
        &["send", "parent", "Hello"],
        &["session", "show", "art"],
        &[
            "start",
            "codex",
            "--folder",
            "/",
            "--handle",
            "audit",
            "--private",
        ],
    ] {
        assert_eq!(run(args), (Some(0), String::new()), "{args:?}");
    }
    for args in [&["stop", "art"][..], &["output", "art"], &["resume", "art"]] {
        let (code, stderr) = run(args);
        assert_eq!(code, Some(1), "{args:?}");
        assert!(stderr.contains("this agent did not start art"), "{stderr}");
    }
}

#[test]
fn feedback_sends_the_report_for_no_work_item_and_says_what_became_of_it() {
    let sent = Arc::new(Mutex::new(Vec::<(String, serde_json::Value)>::new()));
    let seen = sent.clone();
    let answers = Arc::new(Mutex::new(vec!["off", "sent", "pending"]));
    let server = MockServer::start(Box::new(move |_, path, body| {
        seen.lock()
            .unwrap()
            .push((path.to_string(), serde_json::from_str(body).unwrap()));
        let status = answers.lock().unwrap().pop().unwrap();
        (201, format!(r#"{{"status":"{status}"}}"#))
    }));
    let report = |args: &[&str]| {
        let mut cmd = pinrail();
        cmd.arg("feedback")
            .args(args)
            .args(["--no-start", "--requested-by", "claude-code"])
            .env("PINRAIL_URL", &server.url)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "s-1")
            .current_dir(std::env::temp_dir());
        let out = cmd.output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        String::from_utf8_lossy(&out.stdout).trim().to_string()
    };
    assert_eq!(
        report(&[
            "An unclear error",
            "--message",
            "  pinrail ask said: bad input\n"
        ]),
        "Sent for the person's approval."
    );
    assert_eq!(
        report(&[
            "Filter items by label",
            "--message",
            "It would help.",
            "--kind",
            "idea"
        ]),
        "Sent to the Pinrail team."
    );
    assert_eq!(
        report(&["Another", "--message", "text"]),
        "The person has turned off feedback from agents."
    );
    let sent = sent.lock().unwrap();
    let (path, body) = &sent[0];
    assert_eq!(path, "/api/v1/feedback");
    assert_eq!(body["requested_by"], "claude-code");
    assert_eq!(body["session"], "s-1");
    assert_eq!(body["items"], serde_json::json!([]));
    assert_eq!(body["payload"]["subject"], "An unclear error");
    assert_eq!(body["payload"]["message"], "pinrail ask said: bad input");
    assert_eq!(body["payload"]["kind"], "problem");
    assert_eq!(body["payload"]["cli_version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(sent[1].1["payload"]["kind"], "idea");
}

#[test]
fn feedback_reads_the_report_from_stdin() {
    let sent = Arc::new(Mutex::new(None::<serde_json::Value>));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, _, body| {
        *seen.lock().unwrap() = Some(serde_json::from_str(body).unwrap());
        (201, r#"{"status":"pending"}"#.to_string())
    }));
    let mut child = pinrail()
        .args(["feedback", "From stdin", "--file", "-", "--no-start"])
        .env("PINRAIL_URL", &server.url)
        .current_dir(std::env::temp_dir())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(b"What I ran, and what happened.")
        .unwrap();
    let out = child.wait_with_output().unwrap();
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let body = sent.lock().unwrap().clone().unwrap();
    assert_eq!(body["payload"]["message"], "What I ran, and what happened.");
}

/// A checkout of `repo` at `folder`.
fn checkout(folder: &std::path::Path, repo: &str) {
    std::fs::create_dir_all(folder).unwrap();
    let url = format!("git@github.com:{repo}.git");
    for args in [
        &["init", "-q"][..],
        &["remote", "add", "origin", url.as_str()][..],
    ] {
        let done = Command::new("git")
            .arg("-C")
            .arg(folder)
            .args(args)
            .status()
            .unwrap();
        assert!(done.success());
    }
}

#[test]
fn a_command_in_a_nested_clone_names_the_outer_repository_unless_told_which() {
    let sent = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
    let seen = sent.clone();
    let server = MockServer::start(Box::new(move |_, path, body| {
        let body: serde_json::Value = serde_json::from_str(body).unwrap_or_default();
        seen.lock().unwrap().push(body);
        match path {
            "/api/v1/reviews" => (201, review("pending")),
            _ => (200, "{}".to_string()),
        }
    }));
    let home = tempdir();
    checkout(&home, "me/dotfiles");
    let app = home.join("app");
    checkout(&app, "acme/app");
    let clone = app.join("vendor/lib");
    checkout(&clone, "other/lib");
    let last = |folder: &std::path::Path, args: &[&str], input: Option<&str>| {
        let mut cmd = pinrail();
        cmd.args(args)
            .current_dir(folder)
            .env("PINRAIL_URL", &server.url)
            .env("HOME", home.as_os_str())
            .env("USERPROFILE", home.as_os_str())
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1");
        if let Some(input) = input {
            let file = home.join("input.json");
            std::fs::write(&file, input).unwrap();
            cmd.stdin(std::fs::File::open(file).unwrap());
        }
        let out = cmd.output().unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        sent.lock().unwrap().pop().unwrap()
    };
    let submit = ["submit", "list", "--title", "t", "--no-start"];
    let status = ["status", "Working", "--no-start"];
    let hook = serde_json::json!({"session_id": "c-1", "cwd": clone.to_str(), "prompt": "go"});

    for body in [
        last(&clone, &submit, None),
        last(&clone, &status, None),
        last(
            &home,
            &["hook", "claude-code", "prompt"],
            Some(&hook.to_string()),
        ),
    ] {
        assert_eq!(body["origin"]["repo"], "other/lib", "{body}");
        assert_eq!(body["origin"]["inside"], "acme/app", "{body}");
    }
    let body = last(&clone, &["items", "add", "One"], None);
    assert_eq!(
        (&body["repo"], &body["inside"]),
        (&"other/lib".into(), &"acme/app".into())
    );

    // a repository the agent names is where it works
    let mut named = submit.to_vec();
    named.extend(["--origin", "repo=other/lib"]);
    assert!(last(&clone, &named, None)["origin"].get("inside").is_none());
    let named = ["items", "add", "One", "--repo", "other/lib"];
    assert!(last(&clone, &named, None).get("inside").is_none());
    // and a checkout of the home folder holds no other
    let body = last(&app, &status, None);
    assert_eq!(body["origin"]["repo"], "acme/app");
    assert!(body["origin"].get("inside").is_none(), "{body}");
}

/// A message as the core answers it, with `fields` over the usual ones.
fn a_message(fields: serde_json::Value) -> String {
    let mut message = serde_json::json!({
        "id": 5, "text": "Use port 4000\n\nNot 3000.", "sent_by": "claude-code",
        "sent_at": "2026-12-28T10:00:00Z", "delivered_at": null, "state": "queued",
        "route": "type", "held": null,
        "from": {"agent": "claude-code", "id": "ses_me", "name": "Lead"},
        "session": {"agent": "codex", "id": "ses_1", "name": "Add the API", "handle": "api"},
    });
    for (key, value) in fields.as_object().unwrap() {
        message[key] = value.clone();
    }
    message.to_string()
}

#[test]
fn send_says_whether_the_agent_received_the_message() {
    let sent_to = |now: serde_json::Value| {
        let server = MockServer::start(Box::new(move |method, path, _| match (method, path) {
            ("POST", "/api/v1/sessions/codex/ses_1/messages") => {
                (201, a_message(serde_json::json!({})))
            }
            ("GET", "/api/v1/messages/5") => (200, a_message(now.clone())),
            other => panic!("unexpected {other:?}"),
        }));
        let data = data_dir_with_token("tok");
        let out = pinrail()
            .args(["send", "codex/ses_1", "Use port 4000"])
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(0));
        String::from_utf8(out.stdout).unwrap()
    };
    let received = sent_to(serde_json::json!({
        "state": "delivered", "delivered_at": "2026-12-28T10:00:02Z"}));
    assert!(
        received.starts_with("Sent message 5 to ses_1: received by the agent "),
        "{received}"
    );
    assert!(!received.contains("withdraw"), "{received}");
    assert_eq!(
        sent_to(serde_json::json!({"held": "working"})),
        "Sent message 5 to ses_1: waiting until the agent finishes its turn.\n\
         To withdraw it while it waits, run: pinrail message withdraw 5\n"
    );
}

#[test]
fn message_shows_a_message_and_withdraws_it() {
    let server = MockServer::start(Box::new(|method, path, body| match (method, path) {
        ("GET", "/api/v1/messages/5") => (200, a_message(serde_json::json!({"held": "working"}))),
        ("POST", "/api/v1/messages/5/withdraw") => {
            let body: serde_json::Value = serde_json::from_str(body).unwrap();
            assert_eq!(body["from"]["session"], "c-1");
            (
                200,
                a_message(serde_json::json!({
                    "state": "withdrawn", "withdrawn_at": "2026-12-28T10:01:00Z"})),
            )
        }
        ("POST", "/api/v1/messages/6/withdraw") => (
            409,
            r#"{"error":"conflict","message":"The agent has already received this message."}"#
                .into(),
        ),
        other => panic!("unexpected {other:?}"),
    }));
    let data = data_dir_with_token("tok");
    let run = |args: &[&str]| {
        pinrail()
            .arg("message")
            .args(args)
            .env("PINRAIL_JSON", "0")
            .env("PINRAIL_URL", &server.url)
            .env("PINRAIL_DATA_DIR", &data.0)
            .env("CLAUDECODE", "1")
            .env("CLAUDE_CODE_SESSION_ID", "c-1")
            .output()
            .unwrap()
    };
    let shown = String::from_utf8(run(&["show", "5"]).stdout).unwrap();
    assert!(
        shown.starts_with(
            "Message 5 to api (ses_1): waiting until the agent finishes its turn\n\
             Sent by the agent session Lead (ses_me) "
        ),
        "{shown}"
    );
    assert!(
        shown.ends_with("\n\nUse port 4000\n\nNot 3000.\n"),
        "{shown}"
    );
    let taken = String::from_utf8(run(&["withdraw", "5"]).stdout).unwrap();
    assert!(
        taken.starts_with("Message 5 to api (ses_1): withdrawn "),
        "{taken}"
    );
    let late = run(&["withdraw", "6"]);
    assert_ne!(late.status.code(), Some(0));
    assert!(String::from_utf8_lossy(&late.stderr).contains("already received"));
}

#[test]
fn session_show_lists_the_messages_that_wait() {
    let server = MockServer::start(Box::new(|method, path, _| match (method, path) {
        ("GET", "/api/v1/sessions/codex/ses_1?parts=statuses%2Citems%2Cmessages") => {
            let mut thread: serde_json::Value = serde_json::from_str(THREAD).unwrap();
            let message =
                |fields| -> serde_json::Value { serde_json::from_str(&a_message(fields)).unwrap() };
            thread["messages"] = serde_json::json!([
                message(serde_json::json!({"id": 4, "state": "delivered", "text": "An old one"})),
                message(serde_json::json!({"held": "working"})),
            ]);
            (200, thread.to_string())
        }
        other => panic!("unexpected {other:?}"),
    }));
    let out = pinrail()
        .args(["session", "show", "codex/ses_1"])
        .env("PINRAIL_JSON", "0")
        .env("PINRAIL_URL", &server.url)
        .output()
        .unwrap();
    let shown = String::from_utf8(out.stdout).unwrap();
    assert!(
        shown.contains(
            "Messages the agent has not received:\n\
             - 5 from the agent session Lead (ses_me), sent "
        ),
        "{shown}"
    );
    assert!(
        shown.contains(": waiting until the agent finishes its turn\n  Use port 4000\n"),
        "{shown}"
    );
    assert!(!shown.contains("An old one"), "{shown}");
}
