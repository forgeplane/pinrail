//! Trusting Pinrail's hooks in Codex. Codex runs a hook of the person's
//! only when `config.toml` holds the hash of its handler, and shows a
//! review screen at its start otherwise. Pinrail asks Codex's own app
//! server for the hooks and their hashes, and writes the hash of each of
//! its own handlers, exactly as it installed them, so that no other hook
//! is trusted on the person's behalf. Removing the hooks removes those
//! entries again.

use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::time::{Duration, Instant};

use serde_json::{Map, Value, json};

use crate::integration::{COMMAND_PREFIX, HookEntry, Integration, TIMEOUT_SECONDS};

/// How long the app server has for the whole exchange, its start through
/// the login shell included.
const WITHIN: Duration = Duration::from_secs(20);

/// Trusts Pinrail's handlers in `plan`'s file that Codex does not trust
/// yet, through the app server that `command` starts, and returns how many
/// it trusted.
pub(crate) fn trust(plan: &Integration, command: Command) -> Result<usize, String> {
    with_server(command, |server| {
        let hashes = untrusted(&server.hooks(plan)?, plan);
        if hashes.is_empty() {
            return Ok(0);
        }
        let count = hashes.len();
        server.call(
            "config/batchWrite",
            json!({
                "edits": [{"keyPath": "hooks.state", "mergeStrategy": "upsert", "value": hashes}],
                "reloadUserConfig": true
            }),
        )?;
        Ok(count)
    })
}

/// Removes the entries of `hooks.state` in the person's `config.toml` that
/// trust Pinrail's handlers in `plan`'s file, of this version or another,
/// through the app server that `command` starts, and returns how many it
/// removed. It runs before the handlers are removed, while Codex still
/// lists them.
pub(crate) fn untrust(plan: &Integration, command: Command) -> Result<usize, String> {
    with_server(command, |server| {
        let ours = pinrail_keys(&server.hooks(plan)?, plan);
        if ours.is_empty() {
            return Ok(0);
        }
        let config = server.call("config/read", json!({"includeLayers": true}))?;
        let Some(user) = config["layers"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|layer| layer["name"]["type"] == "user")
        else {
            return Ok(0);
        };
        let Some(mut state) = user["config"]["hooks"]["state"].as_object().cloned() else {
            return Ok(0);
        };
        let before = state.len();
        state.retain(|key, _| !ours.contains(key));
        let count = before - state.len();
        if count == 0 {
            return Ok(0);
        }
        // the whole table, in place of the one read, unless it has changed
        server.call(
            "config/batchWrite",
            json!({
                "edits": [{"keyPath": "hooks.state", "mergeStrategy": "replace", "value": state}],
                "expectedVersion": user["version"],
                "reloadUserConfig": true
            }),
        )?;
        Ok(count)
    })
}

/// Starts the app server with `command`, initializes it, runs `talk` with
/// it, and stops it.
fn with_server(
    mut command: Command,
    talk: impl FnOnce(&mut Server) -> Result<usize, String>,
) -> Result<usize, String> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Codex's app server did not start: {e}"))?;
    let result = initialize(&mut child).and_then(|mut server| talk(&mut server));
    let _ = child.kill();
    let _ = child.wait();
    result
}

fn initialize(child: &mut Child) -> Result<Server, String> {
    let stdin = child.stdin.take().expect("stdin is piped");
    let stdout = child.stdout.take().expect("stdout is piped");
    let (lines, received) = channel();
    std::thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let Ok(line) = line else { break };
            if lines.send(line).is_err() {
                break;
            }
        }
    });
    let mut server = Server {
        stdin,
        received,
        until: Instant::now() + WITHIN,
        last_id: 0,
    };
    server.call(
        "initialize",
        json!({"clientInfo": {"name": "pinrail", "version": env!("CARGO_PKG_VERSION")}}),
    )?;
    server.notify("initialized")?;
    Ok(server)
}

/// The hooks in `plan`'s file, as Codex lists them.
fn in_file<'a>(listed: &'a Value, plan: &Integration) -> impl Iterator<Item = &'a Value> {
    let file = plan.file.to_string_lossy().into_owned();
    listed["data"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|entry| entry["hooks"].as_array().into_iter().flatten())
        .filter(move |hook| {
            hook["sourcePath"]
                .as_str()
                .is_some_and(|path| same_path(path, &file))
        })
}

/// The keys Codex gives Pinrail's handlers in `plan`'s file, in the result
/// of `hooks/list`, of this version or another.
fn pinrail_keys(listed: &Value, plan: &Integration) -> Vec<String> {
    in_file(listed, plan)
        .filter(|hook| {
            hook["command"]
                .as_str()
                .is_some_and(|c| c.starts_with(COMMAND_PREFIX))
        })
        .filter_map(|hook| hook["key"].as_str().map(str::to_string))
        .collect()
}

/// Pinrail's handlers in `plan`'s file that Codex does not trust, in the
/// result of `hooks/list`, as the entries of `hooks.state` that trust them:
/// each key with `{"trusted_hash": <Codex's hash>}`. A handler counts only
/// when it is exactly as Pinrail installed it.
pub(crate) fn untrusted(listed: &Value, plan: &Integration) -> Map<String, Value> {
    in_file(listed, plan)
        .filter(|hook| matches!(hook["trustStatus"].as_str(), Some("untrusted" | "modified")))
        .filter(|hook| plan.entries.iter().any(|entry| as_installed(hook, entry)))
        .filter_map(|hook| {
            let key = hook["key"].as_str()?.to_string();
            let hash = hook["currentHash"].as_str()?;
            Some((key, json!({"trusted_hash": hash})))
        })
        .collect()
}

/// Whether two spellings of a path name one file: as they are, on Unix
/// through symlinks, or on Windows with either separator, in any case, and
/// without the `\\?\` of a long path, a share's `\\?\UNC\server` as
/// `\\server`.
fn same_path(a: &str, b: &str) -> bool {
    if !cfg!(windows) {
        // through a symlink, such as a linked CODEX_HOME, too
        let real = |p: &str| std::fs::canonicalize(p).ok();
        return a == b || real(a).is_some_and(|a| Some(a) == real(b));
    }
    let plain = |p: &str| {
        let p = p.replace('/', "\\");
        let p = match p.strip_prefix(r"\\?\UNC\") {
            Some(share) => format!(r"\\{share}"),
            None => p.strip_prefix(r"\\?\").map(str::to_string).unwrap_or(p),
        };
        p.to_lowercase()
    };
    plain(a) == plain(b)
}

/// Whether Codex's description of a hook is `entry` as Pinrail writes it.
fn as_installed(hook: &Value, entry: &HookEntry) -> bool {
    hook["handlerType"] == "command"
        && hook["command"].as_str() == Some(&entry.command)
        && hook["eventName"].as_str() == Some(&event_name(entry.event))
        && hook["async"].as_bool().unwrap_or(false) == entry.background
        && hook["timeoutSec"].as_u64() == Some(TIMEOUT_SECONDS)
        && hook["matcher"].as_str() == entry.matcher
}

/// The app server's name of a hooks file event: `userPromptSubmit` for
/// `UserPromptSubmit`.
fn event_name(event: &str) -> String {
    let mut chars = event.chars();
    chars
        .next()
        .map(|first| first.to_ascii_lowercase().to_string() + chars.as_str())
        .unwrap_or_default()
}

/// The app server, over its standard input and output, one JSON message
/// per line.
struct Server {
    stdin: ChildStdin,
    received: Receiver<String>,
    until: Instant,
    last_id: u64,
}

impl Server {
    /// The result of `hooks/list` for the folder of `plan`'s file.
    fn hooks(&mut self, plan: &Integration) -> Result<Value, String> {
        let folder = plan.file.parent().unwrap_or(&plan.file);
        self.call("hooks/list", json!({"cwds": [folder]}))
    }

    fn send(&mut self, message: Value) -> Result<(), String> {
        writeln!(self.stdin, "{message}")
            .and_then(|()| self.stdin.flush())
            .map_err(|e| format!("Codex's app server stopped: {e}"))
    }

    fn notify(&mut self, method: &str) -> Result<(), String> {
        self.send(json!({"jsonrpc": "2.0", "method": method}))
    }

    /// The result of `method`. Lines that are not the answer, such as
    /// notifications or what the login shell prints, are skipped.
    fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.last_id += 1;
        let id = self.last_id;
        self.send(json!({"jsonrpc": "2.0", "id": id, "method": method, "params": params}))?;
        loop {
            let left = self.until.saturating_duration_since(Instant::now());
            let line = match self.received.recv_timeout(left) {
                Ok(line) => line,
                Err(RecvTimeoutError::Timeout) => {
                    return Err(format!(
                        "Codex's app server did not answer {method} in time"
                    ));
                }
                Err(RecvTimeoutError::Disconnected) => {
                    return Err("Codex's app server stopped".to_string());
                }
            };
            let Ok(message) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if message["id"].as_u64() != Some(id) {
                continue;
            }
            if let Some(error) = message.get("error") {
                let detail = error["message"].as_str().unwrap_or("an error");
                return Err(format!("Codex's app server refused {method}: {detail}"));
            }
            return Ok(message["result"].clone());
        }
    }
}

#[cfg(test)]
/// An app server in a shell script: after a line of the login shell's
/// own output, it answers `initialize`, answers `hooks/list` with the
/// fixture, and keeps the `config/batchWrite` request in `$OUT`.
/// A fake app server, in Node, which builds Pinrail and runs the same on
/// every system: it greets as a login shell would, answers `initialize`
/// and `hooks/list` from the fixture, and keeps the `config/batchWrite`
/// request in `$OUT`.
#[cfg(test)]
pub(crate) const FAKE_SERVER: &str = r#"
const fs = require("fs");
console.log("Welcome to the login shell");
let rest = "";
process.stdin.on("data", (chunk) => {
  rest += chunk;
  let at;
  while ((at = rest.indexOf("\n")) >= 0) {
    const line = rest.slice(0, at);
    rest = rest.slice(at + 1);
    const id = (/"id":(\d+)/.exec(line) || [])[1];
    if (line.includes('"method":"initialize"')) console.log(`{"id":${id},"result":{}}`);
    if (line.includes('"method":"hooks/list"')) {
      const list = JSON.parse(fs.readFileSync(process.env.LIST, "utf8"));
      list.id = Number(id);
      console.log(JSON.stringify(list));
    }
    if (line.includes('"method":"config/read"')) {
      const config = process.env.CONFIG ? fs.readFileSync(process.env.CONFIG, "utf8") : '{"layers":[]}';
      console.log(`{"id":${id},"result":${config}}`);
    }
    if (line.includes('"method":"config/batchWrite"')) {
      fs.writeFileSync(process.env.OUT, line + "\n");
      console.log(`{"id":${id},"result":{"status":"ok"}}`);
    }
  }
});
"#;

/// A command that runs the fake app server, answering `hooks/list` from
/// the fixture and keeping the `config/batchWrite` request in `out`.
#[cfg(test)]
pub(crate) fn fake_app_server(out: &std::path::Path) -> Command {
    let mut command = Command::new("node");
    command
        .args(["-e", FAKE_SERVER])
        .env(
            "LIST",
            concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/tests/fixtures/codex-app-server/hooks-list.json"
            ),
        )
        .env("OUT", out);
    command
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;
    use crate::agent::Agent;

    /// Codex names the hooks file by its real path, while Pinrail may
    /// reach it through a symlinked CODEX_HOME.
    #[cfg(unix)]
    #[test]
    fn the_hooks_file_is_known_through_a_symlinked_folder() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("codex");
        std::fs::create_dir(&real).unwrap();
        std::fs::write(real.join("hooks.json"), "{}").unwrap();
        std::os::unix::fs::symlink(&real, dir.path().join("linked")).unwrap();
        let through_link = dir.path().join("linked/hooks.json");
        let canonical = real.join("hooks.json").canonicalize().unwrap();
        assert!(same_path(
            &canonical.to_string_lossy(),
            &through_link.to_string_lossy()
        ));
        assert!(!same_path(
            &canonical.to_string_lossy(),
            &dir.path().join("linked/other.json").to_string_lossy()
        ));
    }

    #[cfg(windows)]
    #[test]
    fn a_long_path_to_a_share_is_the_share_s_path() {
        assert!(same_path(
            r"\\?\UNC\server\share\hooks.json",
            r"\\server\share\hooks.json"
        ));
        assert!(same_path(
            r"\\?\C:\Users\me\hooks.json",
            "c:/users/me/hooks.json"
        ));
        assert!(!same_path(r"\\?\UNC\server\share\a", r"\\server\other\a"));
    }
    use crate::agents::Codex;

    fn plan() -> Integration {
        Codex
            .integration(Path::new("/Users/you"), &|_| None)
            .unwrap()
    }

    /// The hooks file the fixture names, as Codex writes its path on Unix.
    const FIXTURE_FILE: &str = "/Users/you/.codex/hooks.json";

    /// The fixture, naming the plan's hooks file as this system writes its
    /// path, and Pinrail's commands as this system's are.
    fn fixture() -> String {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/codex-app-server/hooks-list.json"
        );
        let file = plan().file.display().to_string().replace('\\', "\\\\");
        // as JSON writes them, quotes and all
        let unix = serde_json::to_string(r#""${PINRAIL_CLI:-pinrail}" hook"#).unwrap();
        let ours = serde_json::to_string(crate::integration::COMMAND_PREFIX).unwrap();
        std::fs::read_to_string(path)
            .unwrap()
            .replace(FIXTURE_FILE, &file)
            .replace(unix.trim_matches('"'), ours.trim_matches('"'))
    }

    fn listed() -> Value {
        serde_json::from_str::<Value>(&fixture()).unwrap()["result"].clone()
    }

    /// The key Codex gives one of the plan's handlers.
    fn key(handler: &str) -> String {
        format!("{}:{handler}", plan().file.display())
    }

    #[test]
    fn only_pinrail_s_handlers_as_installed_are_trusted() {
        let hashes = untrusted(&listed(), &plan());
        // seven of Pinrail's, and not the person's own SessionStart hook
        assert_eq!(hashes.len(), 7);
        assert!(!hashes.contains_key(&key("session_start:0:0")));
        assert_eq!(
            hashes[&key("session_start:1:0")],
            json!({"trusted_hash": "sha256:372fa435cd287901b7cd307bdab1750ab43bcd7330e9178603bb6e72516aa179"})
        );
    }

    /// Codex can spell the file otherwise on Windows: with / for \, in
    /// other capitals, or with the \\?\ of a long path.
    #[cfg(windows)]
    #[test]
    fn the_hooks_file_is_known_however_windows_spells_it() {
        let mut listed = listed();
        let respelt = format!(
            r"\\?\{}",
            plan()
                .file
                .display()
                .to_string()
                .to_uppercase()
                .replace('\\', "/")
        );
        for hook in listed["data"][0]["hooks"].as_array_mut().unwrap() {
            hook["sourcePath"] = json!(respelt);
        }
        assert_eq!(untrusted(&listed, &plan()).len(), 7);
    }

    #[test]
    fn a_trusted_or_edited_handler_is_left_alone() {
        let mut listed = listed();
        for hook in listed["data"][0]["hooks"].as_array_mut().unwrap() {
            match hook["eventName"].as_str().unwrap() {
                "stop" => hook["trustStatus"] = json!("trusted"),
                "interrupt" => hook["timeoutSec"] = json!(30),
                "sessionEnd" => hook["async"] = json!(true),
                _ => {}
            }
        }
        let hashes = untrusted(&listed, &plan());
        assert_eq!(hashes.len(), 4);
        assert!(hashes.keys().all(|k| !k.contains(":stop:")
            && !k.contains(":interrupt:")
            && !k.contains(":session_end:")));
    }

    #[test]
    fn trust_writes_codex_s_hashes_through_its_app_server() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("write.json");
        let list = dir.path().join("hooks-list.json");
        std::fs::write(&list, fixture()).unwrap();
        let mut server = fake_app_server(&out);
        server.env("LIST", &list);
        assert_eq!(trust(&plan(), server), Ok(7));
        let written: Value = serde_json::from_str(&std::fs::read_to_string(&out).unwrap()).unwrap();
        let edit = &written["params"]["edits"][0];
        assert_eq!(edit["keyPath"], "hooks.state");
        assert_eq!(edit["mergeStrategy"], "upsert");
        assert_eq!(edit["value"], Value::Object(untrusted(&listed(), &plan())));
    }

    #[test]
    fn untrust_removes_only_pinrail_s_entries_through_its_app_server() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("write.json");
        let list = dir.path().join("hooks-list.json");
        std::fs::write(&list, fixture()).unwrap();
        // Codex trusts the person's own hook and two of Pinrail's
        let config = dir.path().join("config.json");
        let theirs = json!({"trusted_hash": "sha256:theirs"});
        let state = json!({
            key("session_start:0:0"): theirs,
            key("session_start:1:0"): {"trusted_hash": "sha256:ours"},
            key("stop:0:0"): {"trusted_hash": "sha256:ours"},
            "/elsewhere/hooks.json:stop:0:0": theirs,
        });
        let layers = json!({"layers": [
            {"name": {"type": "system", "file": "/etc/codex/config.toml"}, "version": "sha256:system", "config": {}},
            {"name": {"type": "user", "file": "/Users/you/.codex/config.toml"}, "version": "sha256:user",
             "config": {"model": "o3", "hooks": {"state": state}}},
        ]});
        std::fs::write(&config, layers.to_string()).unwrap();
        let mut server = fake_app_server(&out);
        server.env("LIST", &list).env("CONFIG", &config);
        assert_eq!(untrust(&plan(), server), Ok(2));
        let written: Value = serde_json::from_str(&std::fs::read_to_string(&out).unwrap()).unwrap();
        let params = &written["params"];
        assert_eq!(params["expectedVersion"], "sha256:user");
        let edit = &params["edits"][0];
        assert_eq!(edit["keyPath"], "hooks.state");
        assert_eq!(edit["mergeStrategy"], "replace");
        assert_eq!(
            edit["value"],
            json!({key("session_start:0:0"): theirs, "/elsewhere/hooks.json:stop:0:0": theirs})
        );
    }

    #[test]
    fn untrust_writes_nothing_when_codex_trusts_none_of_pinrail_s_hooks() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("write.json");
        let list = dir.path().join("hooks-list.json");
        std::fs::write(&list, fixture()).unwrap();
        let mut server = fake_app_server(&out);
        server.env("LIST", &list);
        assert_eq!(untrust(&plan(), server), Ok(0));
        assert!(!out.exists());
    }

    #[test]
    fn an_app_server_that_cannot_start_is_an_error() {
        let command = Command::new("/nonexistent/codex");
        let error = trust(&plan(), command).unwrap_err();
        assert!(
            error.starts_with("Codex's app server did not start"),
            "{error}"
        );
    }
}
