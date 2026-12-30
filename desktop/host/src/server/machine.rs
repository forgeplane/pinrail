//! `machine.*`, `env.probe`, `programs.find` and `agents.usage`: what the
//! machine has, its agents, its folders and the files sent to it.

use super::*;

/// Answers a call about the machine.
pub(super) async fn answer(
    method: &str,
    id: Value,
    message: &Value,
    shared: &Arc<Shared>,
    _caller: &Caller,
) -> (Option<Value>, bool) {
    match method {
        "machine.agents"
        | "machine.connect"
        | "machine.disconnect"
        | "machine.update_skills"
        | "machine.folders"
        | "machine.folder_states"
        | "machine.checkout"
        | "machine.chat"
        | "machine.chat_remove"
        | "machine.transcript_turn"
        | "machine.turn_reply"
        | "machine.history" => {
            let params = params(message).clone();
            let method = method.to_string();
            let shared = shared.clone();
            let done = tokio::task::spawn_blocking(move || machine(&method, &params, &shared))
                .await
                .unwrap_or_else(|e| Err(e.to_string()));
            (
                Some(match done {
                    Ok(value) => result(id, value),
                    Err(e) => error(id, -32602, "invalid", &e),
                }),
                false,
            )
        }
        // the addresses a device could reach this host at, and those it
        // listens on
        "machine.addresses" => {
            let found: Vec<Value> = crate::interfaces::addresses()
                .iter()
                .map(|ip| json!({"address": ip, "network": crate::interfaces::network(ip)}))
                .collect();
            let kept = shared.direct.kept().map(|s| s.to_json());
            let unavailable: Vec<Value> = shared
                .direct
                .unavailable()
                .into_iter()
                .map(|(address, error)| json!({"address": address, "error": error}))
                .collect();
            (
                Some(result(
                    id,
                    json!({
                        "addresses": found,
                        "direct": kept,
                        "listening": shared.direct.listening(),
                        "unavailable": unavailable,
                    }),
                )),
                false,
            )
        }
        // the devices paired with this host, after removing one
        "machine.devices" | "machine.unpair" => {
            let unpair = method == "machine.unpair";
            let device = params(message)["device"]
                .as_str()
                .and_then(crate::pairing::parse_key);
            let paths = shared.paths.clone();
            let done = tokio::task::spawn_blocking(move || {
                let devices = match device {
                    Some(device) if unpair => crate::pairing::unpair(&paths, &device),
                    None if unpair => return Err("device is not a public key".to_string()),
                    _ => crate::pairing::devices(&paths),
                };
                devices.map_err(|e| e.to_string())
            })
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
            (
                Some(match done {
                    Ok(devices) => {
                        // a removed device's direct connections close
                        shared.direct.sweep();
                        result(id, crate::pairing::to_json(&devices))
                    }
                    Err(e) => error(id, -32602, "invalid", &e),
                }),
                false,
            )
        }
        // the parts of a file attached to a message for a session here
        // where the files of the sessions here are
        "machine.files_root" => (
            Some(result(
                id,
                json!({ "path": data_dir(shared).join("sessions") }),
            )),
            false,
        ),
        "machine.upload" | "machine.upload_done" => {
            let params = params(message).clone();
            let data_dir = data_dir(shared);
            let finish = method == "machine.upload_done";
            let done = tokio::task::spawn_blocking(move || {
                if finish {
                    crate::uploads::finish(&data_dir, &params)
                } else {
                    crate::uploads::write(&data_dir, &params)
                }
            })
            .await
            .unwrap_or_else(|e| Err(e.to_string()));
            (
                Some(match done {
                    Ok(value) => result(id, value),
                    Err(e) => error(id, -32602, "invalid", &e),
                }),
                false,
            )
        }
        "env.probe" => {
            let refresh = params(message)
                .get("refresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let outcome = tokio::task::block_in_place(|| shared.probe.get(refresh));
            let mut answer = json!({
                "ok": outcome.failure.is_none(),
                "path_entries": outcome.path_entries(),
                "elapsed_ms": outcome.elapsed.as_millis() as u64,
            });
            if let Some(reason) = outcome.failure {
                answer["reason"] = json!(reason);
            }
            (Some(result(id, answer)), false)
        }
        "programs.find" => {
            let names: Vec<String> = params(message)
                .get("names")
                .and_then(Value::as_array)
                .map(|names| {
                    names
                        .iter()
                        .filter_map(|n| n.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let found = tokio::task::block_in_place(|| {
                let env = agents_env(shared, params(message));
                crate::programs::find(&names, &env)
            });
            (Some(result(id, json!({"programs": found}))), false)
        }
        "agents.usage" => {
            let read = tokio::task::block_in_place(|| {
                crate::usage::read(&agents_env(shared, params(message)))
            });
            (Some(result(id, json!({"agents": read}))), false)
        }
        _ => unsupported(id, method),
    }
}

/// The environment agents start from, with the `PATH` in `params`, when it
/// gives one, over the probed one, as for a spawn's request.
pub(super) fn agents_env(shared: &Shared, params: &Value) -> Vec<(String, String)> {
    let mut env = shared.probe.get(false).vars;
    if let Some(path) = params["path"].as_str() {
        // Windows' own is spelt `Path`, and takes them as one
        env.retain(|(k, _)| !(k == "PATH" || cfg!(windows) && k.eq_ignore_ascii_case("PATH")));
        env.push(("PATH".to_string(), path.to_string()));
    }
    env
}

/// A `machine.*` call on the agents here, their skill and their hooks, or
/// on the folders here.
pub(super) fn machine(method: &str, params: &Value, shared: &Shared) -> Result<Value, String> {
    let text = |key: &str| params[key].as_str().unwrap_or_default();
    let home = crate::agents::home().ok_or("the home folder is not known")?;
    let vars = || agents_env(shared, params);
    match method {
        "machine.agents" => crate::agents::status(&home, &vars(), text("sha")),
        "machine.connect" => crate::agents::connect(
            &home,
            &vars(),
            text("agent"),
            &crate::agents::Skill::from_params(params)?,
        ),
        "machine.disconnect" => {
            crate::agents::disconnect(&home, &vars(), text("agent"), text("sha"))
        }
        "machine.folders" => crate::folders::list(text("path"), &home),
        // the folders the agents here worked in, with their branch now
        "machine.history" => {
            let limit = params["limit"].as_u64().unwrap_or(8) as usize;
            let chats = crate::chats::root(&data_dir(shared));
            let found: Vec<Value> = pinrail_runtime::history::recent_folders(&home, limit)
                .into_iter()
                .filter(|used| !pinrail_runtime::history::under(Path::new(&used.folder), &chats))
                .map(|used| {
                    json!({
                        "branch": pinrail_runtime::checkout::branch(Path::new(&used.folder)),
                        "folder": used.folder,
                        "agent": used.agent,
                        "used_at": used.used_at,
                    })
                })
                .collect();
            Ok(json!(found))
        }
        // what an agent's transcript here says of its latest turn
        "machine.transcript_turn" => {
            let adapter = pinrail_runtime::adapter(text("agent")).ok_or("no such agent")?;
            Ok(json!(adapter.transcript_turn(Path::new(text("path")))))
        }
        "machine.turn_reply" => {
            let adapter = pinrail_runtime::adapter(text("agent")).ok_or("no such agent")?;
            let turn = params["agent_turn"].as_str();
            Ok(json!(adapter.turn_reply(Path::new(text("path")), turn)))
        }
        "machine.chat" => crate::chats::make(
            &data_dir(shared),
            &home,
            &vars(),
            text("agent"),
            text("session"),
        ),
        "machine.chat_remove" => crate::chats::remove(&data_dir(shared), text("session")),
        // the repository a folder is in, and its branch; null outside one
        "machine.checkout" => {
            let found = pinrail_runtime::checkout::of(Path::new(text("folder")));
            Ok(found.map_or(
                Value::Null,
                |f| json!({ "repo": f.repo, "ref": f.reference }),
            ))
        }
        "machine.folder_states" => {
            let folders: Vec<String> = serde_json::from_value(params["folders"].clone())
                .map_err(|_| "folders must be a list of paths")?;
            Ok(crate::folders::states(&folders))
        }
        _ => crate::agents::update(&home, &vars(), &crate::agents::Skill::from_params(params)?),
    }
}
