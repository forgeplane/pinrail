//! `terminal.*`: starting, listing, typing into, reading and stopping the
//! terminals.

use super::*;

/// Answers a `terminal.*` call.
pub(super) async fn answer(
    method: &str,
    id: Value,
    message: &Value,
    shared: &Arc<Shared>,
    _caller: &Caller,
) -> (Option<Value>, bool) {
    match method {
        "terminal.signal" => (Some(reply(id, send_signal(params(message), shared))), false),
        "terminal.stop" => (Some(reply(id, stop(params(message), shared))), false),
        "terminal.spawn" => (
            Some(reply(
                id,
                tokio::task::block_in_place(|| spawn(params(message), shared)),
            )),
            false,
        ),
        "terminal.list" => {
            let list: Vec<Value> = shared
                .terminals
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .values()
                .map(|t| {
                    let mut entry = t.info().to_json();
                    if let Some(leader) = t.foreground() {
                        entry["foreground"] = leader.to_json();
                    }
                    entry
                })
                .collect();
            (Some(result(id, Value::Array(list))), false)
        }
        "terminal.submit" => (
            Some(reply(id, submit(params(message), shared).await)),
            false,
        ),
        "terminal.text" => (Some(reply(id, text(params(message), shared).await)), false),
        "terminal.screen" => (
            Some(reply(id, screen(params(message), shared).await)),
            false,
        ),
        _ => unsupported(id, method),
    }
}

/// The command that starts the person's shell, as a login shell when
/// `login` is set.
#[cfg(unix)]
fn shell_argv(login: bool, _shared: &Shared) -> Vec<String> {
    crate::probe::shell_argv(login)
}

/// The command that starts the person's shell, found on the `PATH` of
/// their environment, which Windows reads from the registry without
/// running a shell. A host started over SSH has only the machine's.
#[cfg(windows)]
fn shell_argv(login: bool, shared: &Shared) -> Vec<String> {
    let vars = shared.probe.get(false).vars;
    let path = vars
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case("PATH"))
        .map(|(_, value)| value.as_str());
    crate::probe::shell_argv(login, path)
}

/// `terminal.spawn`: starts a program in a new terminal.
pub(super) fn spawn(params: &Value, shared: &Shared) -> Result<Value, Failure> {
    let invalid = |what: &str| Failure("invalid", format!("{what} is missing or invalid"));
    let argv: Vec<String> = match params.get("shell") {
        // the person's shell, which only their own computer knows
        Some(kind) => match kind.as_str() {
            Some("login") => shell_argv(true, shared),
            Some("interactive") => shell_argv(false, shared),
            _ => return Err(invalid("shell")),
        },
        None => params
            .get("argv")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .filter(|a: &Vec<String>| !a.is_empty())
            .ok_or_else(|| invalid("argv"))?,
    };
    let cwd = params
        .get("cwd")
        .and_then(Value::as_str)
        .ok_or_else(|| invalid("cwd"))?;
    let size = |key| {
        params
            .get(key)
            .and_then(Value::as_u64)
            .and_then(|n| u16::try_from(n).ok())
            .filter(|&n| n > 0)
    };
    let (cols, rows) = (
        size("cols").ok_or_else(|| invalid("cols"))?,
        size("rows").ok_or_else(|| invalid("rows"))?,
    );
    let strings = |key| -> BTreeMap<String, String> {
        params
            .get(key)
            .and_then(Value::as_object)
            .map(|m| {
                m.iter()
                    .filter_map(|(k, v)| Some((k.clone(), v.as_str()?.to_string())))
                    .collect()
            })
            .unwrap_or_default()
    };
    let labels = params.get("labels").cloned().unwrap_or_else(|| json!({}));
    let ephemeral = params.get("ephemeral").and_then(Value::as_bool) == Some(true);
    let open_files = OPEN_FILES.get().copied().unwrap_or(256);
    let most = terminal_limit(open_files);
    if shared.live_terminals() >= most {
        return Err(Failure(
            "limit",
            format!(
                "the host runs {most} terminals already, as many as its limit of {open_files} open files allows"
            ),
        ));
    }
    let id = format!("t_{}", crate::random_hex(8));
    // the person's login environment, unless the core asks for the host's
    let base: Vec<(String, String)> = match params.get("env_base").and_then(Value::as_str) {
        Some("host") => std::env::vars().collect(),
        _ => shared.probe.get(false).vars,
    };
    let env = environment::build(&environment::Request {
        base: &base,
        env: &strings("env"),
        session_env: &strings("session_env"),
        cwd,
        terminal: &id,
    });
    let mut record = json!({
        "id": id,
        "holder": null,
        "pid": null,
        "process_started": null,
        "argv0": argv[0],
        "cwd": cwd,
        "labels": labels,
        "cols": cols,
        "rows": rows,
        "started_at": crate::now(),
        "ended_at": null,
        "exit": null,
    });
    if ephemeral {
        record["ephemeral"] = json!(true);
    }
    // written before the program starts, so a host that crashes during a
    // spawn leaves a record of it
    shared
        .context
        .records
        .insert_now(&id, record.clone())
        .map_err(|e| Failure("spawn_failed", e.to_string()))?;
    if !Path::new(cwd).is_dir() {
        shared.context.records.remove(&id);
        return Err(Failure("folder_missing", format!("{cwd} does not exist")));
    }
    // the recent output, kept for a host that starts after a crash
    let ring = crate::ring::SharedRing::create().ok();
    let (holder, spawned) = shared
        .holders
        .spawn(
            &id,
            &argv,
            cwd,
            &env,
            (cols, rows),
            ring.as_ref().map(|r| r.fd()),
        )
        .map_err(|e| {
            shared.context.records.remove(&id);
            match e {
                SpawnError::FolderMissing => {
                    Failure("folder_missing", format!("{cwd} does not exist"))
                }
                SpawnError::NotFound(name) => Failure("not_found", format!("{name} was not found")),
                SpawnError::Io(error) => Failure("spawn_failed", error.to_string()),
            }
        })?;
    record["holder"] = json!(holder);
    record["pid"] = json!(spawned.pid);
    record["process_started"] = json!(spawned.started);
    shared.context.records.update(&id, |r| *r = record);
    let screen = terminal::screen(cols, rows, SCROLLBACK_LINES)
        .map_err(|e| Failure("spawn_failed", e.to_string()))?;
    let pid = spawned.pid;
    let forget = {
        let (holders, holder, id) = (shared.holders.clone(), holder.clone(), id.clone());
        Box::new(move || holders.forget(&holder, &id))
    };
    let terminal = Terminal::start(
        id.clone(),
        spawned,
        labels.clone(),
        (cols, rows),
        screen,
        shared.context.clone(),
        terminal::Holding {
            forget,
            ring,
            held: Vec::new(),
        },
    )
    .map_err(|e| Failure("spawn_failed", e.to_string()))?;
    let info = terminal.info();
    if ephemeral {
        shared
            .ephemeral
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(id.clone());
    }
    shared.add_terminal(id.clone(), terminal);
    shared.context.events.emit(
        "spawned",
        json!({"terminal": id, "pid": pid, "labels": labels, "cols": cols, "rows": rows}),
    );
    Ok(
        json!({"terminal": id, "pid": pid, "process_started": info.process_started,
               "started_at": info.started_at}),
    )
}

/// The terminal a call names, or `not_found`.
pub(super) fn with_terminal<T>(
    params: &Value,
    shared: &Shared,
    act: impl FnOnce(&Terminal) -> Result<T, Failure>,
) -> Result<T, Failure> {
    let id = params.get("terminal").and_then(Value::as_str).unwrap_or("");
    let terminals = shared.terminals.lock().unwrap_or_else(|e| e.into_inner());
    let terminal = terminals
        .get(id)
        .ok_or_else(|| Failure("not_found", format!("no terminal {id:?}")))?;
    act(terminal)
}

pub(super) fn signal_failure(error: SignalError) -> Failure {
    match error {
        SignalError::Exited => Failure("exited", "the program has exited".to_string()),
        SignalError::Io(error) => Failure("signal_failed", error.to_string()),
    }
}

/// `terminal.signal {terminal, signal}`.
pub(super) fn send_signal(params: &Value, shared: &Shared) -> Result<Value, Failure> {
    let name = params.get("signal").and_then(Value::as_str).unwrap_or("");
    let number = terminal::signal_number(name)
        .ok_or_else(|| Failure("invalid", format!("no signal {name:?}")))?;
    with_terminal(params, shared, |t| t.signal(number).map_err(signal_failure))?;
    Ok(json!({}))
}

/// `terminal.stop {terminal, grace_ms}`.
pub(super) fn stop(params: &Value, shared: &Shared) -> Result<Value, Failure> {
    let grace = params
        .get("grace_ms")
        .and_then(Value::as_u64)
        .unwrap_or(2_000);
    with_terminal(params, shared, |t| {
        t.stop(Duration::from_millis(grace), Reason::Stopped)
            .map_err(signal_failure)
    })?;
    Ok(json!({}))
}

/// `terminal.submit`: answers once the message has been typed, which can
/// take seconds; every call runs in a task of its own, so other calls are
/// not held up.
pub(super) async fn submit(params: &Value, shared: &Shared) -> Result<Value, Failure> {
    let millis = |key, default| {
        Duration::from_millis(params.get(key).and_then(Value::as_u64).unwrap_or(default))
    };
    let text = params
        .get("text")
        .and_then(Value::as_str)
        .ok_or_else(|| Failure("invalid", "text is missing".to_string()))?;
    let request = terminal::Submit {
        text: text.to_string(),
        bracketed: params
            .get("bracketed")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        settle: millis("settle_ms", 300),
        max: millis("max_ms", 2_000),
        startup_quiet: millis("startup_quiet_ms", 800),
        clear: params
            .get("clear")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        submit: params
            .get("submit")
            .and_then(Value::as_str)
            .unwrap_or("\r")
            .to_string(),
        expect_pid: params
            .get("expect_pid")
            .and_then(Value::as_u64)
            .and_then(|p| u32::try_from(p).ok()),
        idle_since: params
            .get("idle_since")
            .and_then(Value::as_str)
            .map(str::to_string),
        anyway: params
            .get("anyway")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        unless_blocked: params
            .get("unless_blocked")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    };
    let typed = with_terminal(params, shared, |t| Ok(t.submit(request)))?;
    typed
        .await
        .map_err(|refused| Failure(refused.code(), format!("{refused:?}")))?;
    Ok(json!({"ok": true}))
}

/// `terminal.attach {terminal, mode, cols, rows, history, formats,
/// resume_from?}`: opens a terminal channel, paused until the reply that
/// names it has been queued, so the core always knows a channel before its
/// first frame. Returns whether the message was one.
pub(super) fn attach(
    payload: &[u8],
    connection: u64,
    out: &Outbox,
    shared: &Arc<Shared>,
    channels: &Arc<Mutex<BTreeMap<u32, String>>>,
    next_channel: &Arc<std::sync::atomic::AtomicU32>,
) -> bool {
    let Ok(message) = serde_json::from_slice::<Value>(payload) else {
        return false;
    };
    if message.get("method").and_then(Value::as_str) != Some("terminal.attach") {
        return false;
    }
    let Some(id) = message.get("id").cloned() else {
        return true;
    };
    let params = params(&message).clone();
    let size = |key| {
        params
            .get(key)
            .and_then(Value::as_u64)
            .and_then(|n| u16::try_from(n).ok())
            .filter(|&n| n > 0)
    };
    let (Some(cols), Some(rows)) = (size("cols"), size("rows")) else {
        out.reply(&error(id, -32000, "invalid", "cols and rows are required"));
        return true;
    };
    let request = AttachRequest {
        cols,
        rows,
        history: params
            .get("history")
            .and_then(Value::as_u64)
            .unwrap_or(SCROLLBACK_LINES as u64) as usize,
        formats: params
            .get("formats")
            .and_then(Value::as_array)
            .map(|f| {
                f.iter()
                    .filter_map(|v| v.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default(),
        resume_from: params.get("resume_from").and_then(Value::as_u64),
    };
    let terminal_id = params
        .get("terminal")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let channel = next_channel.fetch_add(1, Ordering::Relaxed);
    let viewer = (connection, channel);
    let attached = {
        let terminals = shared.terminals.lock().unwrap_or_else(|e| e.into_inner());
        terminals
            .get(&terminal_id)
            .map(|t| t.attach(viewer, out.clone(), request))
    };
    let (out, shared, channels) = (out.clone(), shared.clone(), channels.clone());
    tokio::spawn(async move {
        let Some(attached) = attached else {
            out.reply(&error(
                id,
                -32000,
                "not_found",
                &format!("no terminal {terminal_id:?}"),
            ));
            return;
        };
        match attached.await {
            Ok(format) => {
                channels
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .insert(channel, terminal_id.clone());
                out.reply(&result(id, json!({"channel": channel, "format": format})));
                if let Some(t) = shared
                    .terminals
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(&terminal_id)
                {
                    t.resume(viewer);
                }
            }
            Err(AttachError::Exited) => {
                out.reply(&error(id, -32000, "exited", "the program has exited"));
            }
            Err(AttachError::Unsupported) => {
                out.reply(&error(
                    id,
                    -32000,
                    "unsupported",
                    "none of these snapshot formats",
                ));
            }
        }
    });
    true
}

/// `terminal.text`: the screen after up to `lines` lines of history.
pub(super) async fn text(params: &Value, shared: &Shared) -> Result<Value, Failure> {
    let id = params.get("terminal").and_then(Value::as_str).unwrap_or("");
    let lines = params.get("lines").and_then(Value::as_u64).unwrap_or(0) as usize;
    let request = {
        let terminals = shared.terminals.lock().unwrap_or_else(|e| e.into_inner());
        let terminal = terminals
            .get(id)
            .ok_or_else(|| Failure("not_found", format!("no terminal {id:?}")))?;
        terminal.text_request(lines)
    };
    let text = request
        .await
        .ok_or_else(|| Failure("not_found", format!("no terminal {id:?}")))?;
    Ok(json!({"text": text}))
}

/// `terminal.screen`: the screen as a paint any emulator reads, with its
/// size, which for an ended terminal is the one it ended with.
pub(super) async fn screen(params: &Value, shared: &Shared) -> Result<Value, Failure> {
    let id = params.get("terminal").and_then(Value::as_str).unwrap_or("");
    let request = {
        let terminals = shared.terminals.lock().unwrap_or_else(|e| e.into_inner());
        match terminals.get(id) {
            Some(terminal) => terminal.paint_request(),
            // one that ended under an earlier host, from its final screen
            None => return kept_screen(id, shared),
        }
    };
    let (paint, (cols, rows)) = request
        .await
        .ok_or_else(|| Failure("not_found", format!("no terminal {id:?}")))?;
    Ok(json!({"paint": String::from_utf8_lossy(&paint), "cols": cols, "rows": rows}))
}

/// The final screen an earlier host kept for an ended terminal, at the
/// size its record names.
pub(super) fn kept_screen(id: &str, shared: &Shared) -> Result<Value, Failure> {
    let missing = || Failure("not_found", format!("no terminal {id:?}"));
    let record = shared.context.records.get(id).ok_or_else(missing)?;
    if record["ended_at"].is_null() {
        return Err(missing());
    }
    let paint =
        fs::read(shared.context.screens.join(format!("{id}.snap"))).map_err(|_| missing())?;
    Ok(json!({
        "paint": String::from_utf8_lossy(&paint),
        "cols": record["cols"],
        "rows": record["rows"],
    }))
}
