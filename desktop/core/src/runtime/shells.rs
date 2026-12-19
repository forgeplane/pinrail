//! The person's own terminals: shells the host runs with no agent and no
//! run. The host's records are the only store of them; the label `shell`
//! tells them from other terminals.

use std::collections::{BTreeMap, HashSet};
use std::time::Duration;

use pinrail_host::link::{HostError, HostLink};
use serde_json::{Value, json};

use super::{LOCAL, RunError, Runtime};
use crate::events::{Notice, SHELLS_CHANGED};

/// A shell to open.
pub struct OpenShell {
    pub host: String,
    /// The folder it starts in, or the home folder.
    pub folder: Option<String>,
    /// The repository it is opened for.
    pub repo: Option<String>,
    pub cols: u16,
    pub rows: u16,
}

/// A terminal the host listed, as the API gives it, if it is a running
/// shell: with the program in its foreground, and whether that is another
/// than the shell.
fn shell_json(host: &str, listed: &Value) -> Option<Value> {
    let shell = listed["labels"].get("shell")?;
    if listed.get("ended_at").is_some() {
        return None;
    }
    let program = listed.get("foreground").cloned().unwrap_or(Value::Null);
    let busy = program["pid"].is_u64() && program["pid"] != listed["pid"];
    Some(json!({
        "terminal": format!("{host}:{}", listed["terminal"].as_str()?),
        "host": host,
        "folder": shell["folder"],
        "repo": shell["repo"],
        "started_at": listed["started_at"],
        "program": program,
        "busy": busy,
    }))
}

fn refused(error: HostError, folder: &str) -> RunError {
    match error {
        HostError::Refused { code, message } => match code.as_str() {
            "folder_missing" => RunError::FolderMissing(folder.to_string()),
            "limit" => RunError::Limit(message),
            // a host that does not know `shell` misses the argv
            "invalid" => RunError::StartFailed(
                "the terminal host is from an older Pinrail and cannot open terminals; update it in Settings › Hosts"
                    .to_string(),
            ),
            _ => RunError::StartFailed(message),
        },
        _ => RunError::HostOffline,
    }
}

impl Runtime {
    /// The shells that run on the connected hosts, oldest first.
    pub async fn shells(&self) -> Vec<Value> {
        self.shells_within(Duration::MAX).await
    }

    /// The shells as [`Self::shells`] gives them, without those of a host
    /// that does not answer within `limit`.
    pub async fn shells_within(&self, limit: Duration) -> Vec<Value> {
        let mut hosts = vec![LOCAL.to_string()];
        hosts.extend(self.servers().keys().cloned());
        let lists = hosts.iter().filter_map(|host| {
            let link = self.ready_link(host)?;
            Some(async move {
                let list = link.call("terminal.list", json!({}));
                let listed = tokio::time::timeout(limit, list).await.ok()?.ok()?;
                Some(self.note_shells(host, &listed))
            })
        });
        let mut shells: Vec<Value> = futures_util::future::join_all(lists)
            .await
            .into_iter()
            .flatten()
            .flatten()
            .collect();
        shells.sort_by(|a, b| a["started_at"].as_str().cmp(&b["started_at"].as_str()));
        shells
    }

    /// Opens the person's shell on a host, and returns it as
    /// [`Self::shells`] does.
    pub async fn open_shell(&self, open: &OpenShell) -> Result<Value, RunError> {
        let link = self.ready_link(&open.host).ok_or(RunError::HostOffline)?;
        let folder = match &open.folder {
            Some(folder) => folder.clone(),
            None => home(&link).await?,
        };
        let local = open.host == LOCAL;
        // on a Linux desktop a terminal's shell is not a login shell, so it
        // starts from the login environment; elsewhere the login shell sets
        // its own
        let login = !local || cfg!(target_os = "macos");
        let mut env = if local {
            self.run_env.clone()
        } else {
            BTreeMap::new()
        };
        if let Some(url) = self.forwarder(&open.host).filter(|_| !local) {
            env.insert("PINRAIL_URL".to_string(), url);
        }
        // the desktop session is this computer's
        let session_env = if local {
            pinrail_host::environment::session_variables(std::env::vars())
        } else {
            BTreeMap::new()
        };
        let spawned = link
            .call(
                "terminal.spawn",
                json!({
                    "shell": if login { "login" } else { "interactive" },
                    "env_base": if login { "host" } else { "login_shell" },
                    "cwd": folder,
                    "cols": open.cols,
                    "rows": open.rows,
                    "env": env,
                    "session_env": session_env,
                    "labels": {"shell": {"folder": folder, "repo": open.repo}},
                    "ephemeral": true,
                }),
            )
            .await
            .map_err(|error| refused(error, &folder))?;
        let terminal = format!(
            "{}:{}",
            open.host,
            spawned["terminal"].as_str().unwrap_or_default()
        );
        self.known_shells().insert(terminal.clone());
        self.shells_changed();
        Ok(json!({
            "terminal": terminal,
            "host": open.host,
            "folder": folder,
            "repo": open.repo,
            "started_at": spawned["started_at"],
            "program": null,
            "busy": false,
        }))
    }

    /// Closes the shell `terminal`, `<host>:<id>`, with the programs in it.
    pub async fn close_shell(&self, terminal: &str) -> Result<(), RunError> {
        let missing = || RunError::NotFound(format!("terminal {terminal}"));
        let (host, id) = terminal.split_once(':').ok_or_else(missing)?;
        if !self.is_shell(terminal).await? {
            return Err(missing());
        }
        let link = self.ready_link(host).ok_or(RunError::HostOffline)?;
        match link
            .call("terminal.stop", json!({"terminal": id, "grace_ms": 2_000}))
            .await
        {
            Ok(_) => Ok(()),
            // it ended meanwhile
            Err(HostError::Refused { code, .. }) if code == "exited" || code == "not_found" => {
                Ok(())
            }
            Err(error) => Err(refused(error, "")),
        }
    }

    /// Closes every shell on the connected hosts, as quitting with
    /// `/runtime/on_quit` at `stop` does. Every shell is asked to close even
    /// when one of them fails, and the first error is returned.
    pub async fn close_shells(&self) -> Result<(), RunError> {
        let shells = self.shells().await;
        let closing = shells
            .iter()
            .filter_map(|shell| shell["terminal"].as_str())
            .map(|terminal| self.close_shell(terminal));
        futures_util::future::join_all(closing)
            .await
            .into_iter()
            .collect()
    }

    /// Whether `terminal`, `<host>:<id>`, is the person's own shell, as its
    /// host says.
    pub async fn is_shell(&self, terminal: &str) -> Result<bool, RunError> {
        if self.known_shells().contains(terminal) {
            return Ok(true);
        }
        let Some((host, id)) = terminal.split_once(':') else {
            return Ok(false);
        };
        let link = self.ready_link(host).ok_or(RunError::HostOffline)?;
        let listed = link
            .call("terminal.list", json!({}))
            .await
            .map_err(|_| RunError::HostOffline)?;
        Ok(listed.as_array().is_some_and(|list| {
            list.iter()
                .any(|t| t["terminal"] == id && t["labels"].get("shell").is_some())
        }))
    }

    /// Takes the shells of `host` from its list of terminals, and returns
    /// them.
    pub(super) fn note_shells(&self, host: &str, listed: &Value) -> Vec<Value> {
        let shells: Vec<Value> = listed
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| shell_json(host, t))
            .collect();
        self.known_shells().extend(
            shells
                .iter()
                .filter_map(|s| s["terminal"].as_str().map(str::to_string)),
        );
        shells
    }

    /// Tells the windows when an event of `host` is about a shell: it
    /// ended, or another program came to its foreground.
    pub(super) fn shell_event(&self, host: &str, method: &str, params: &Value) {
        let Some(id) = params["terminal"].as_str() else {
            return;
        };
        let terminal = format!("{host}:{id}");
        let known = if method == "exited" {
            self.known_shells().remove(&terminal)
        } else {
            self.known_shells().contains(&terminal)
        };
        if known {
            self.shells_changed();
        }
    }

    /// Tells the windows to read the shells again.
    pub(super) fn shells_changed(&self) {
        self.bus
            .publish(Notice::new(0, SHELLS_CHANGED, &Value::Null));
    }

    fn known_shells(&self) -> std::sync::MutexGuard<'_, HashSet<String>> {
        self.shells.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// The home folder on the link's computer.
async fn home(link: &HostLink) -> Result<String, RunError> {
    let listed = link
        .call("machine.folders", json!({"path": ""}))
        .await
        .map_err(|error| refused(error, "~"))?;
    listed["path"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| RunError::StartFailed("the host named no home folder".to_string()))
}
