//! Uninstalling Pinrail from a server: stopping the host there, and
//! deleting what [`crate::ssh_install`] and the host wrote.
//!
//! The agents are disconnected and their runs ended through the link
//! before this, while the host still answers. The scripts here run in the
//! person's login shell, as the host does, so that they find the same data
//! folder.

use std::path::Path;
use std::time::Duration;

/// How long each script may take: the host has 15 seconds to exit.
const SCRIPT_FOR: Duration = Duration::from_secs(60);

/// The remote command: the login shell, which then runs `sh` on the script
/// it reads from standard input.
const REMOTE: &str = r#"exec sh -c 'exec "${SHELL:-/bin/sh}" -l -c "exec sh -s"'"#;

/// The host's data folder, as `pinrail-host` finds it.
pub(crate) const DATA: &str =
    r#"d="${PINRAIL_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pinrail}""#;

/// Prints whether the Pinrail app keeps its data on the server. The app
/// then uses the same host, data folder and agents' settings.
fn app_script() -> String {
    format!(
        r#"{{
{DATA}
if [ -e "$d/pinrail.db" ]; then echo app=yes; else echo app=no; fi
}} </dev/null
"#
    )
}

/// Stops the host, then deletes its files, the programs, and the link
/// `~/.local/bin/pinrail` when it leads to them. A folder goes only once
/// nothing else is in it.
fn remove_script() -> String {
    format!(
        r#"{{
set -e
{DATA}
b="$HOME/{bin}"
if [ -x "$b/pinrail-host" ]; then "$b/pinrail-host" stop --data-dir "$d" >&2; fi
s=$(cat "$d/host/socket_dir" 2>/dev/null || true)
if [ -n "$s" ] && [ -d "$s" ]; then
  rm -f "$s/host.sock" "$s"/holder.*.sock
  rmdir "$s" 2>/dev/null || true
fi
l="$HOME/.local/bin/pinrail"
if [ -L "$l" ] && [ "$(readlink "$l")" = "$b/pinrail" ]; then rm -f "$l"; fi
if grep -q "\"forwarder\":true" "$d/server.json" 2>/dev/null; then rm -f "$d/server.json"; fi
rm -rf "$d/host" "$d/sessions"
rm -rf "$b/Pinrail Host.app" "$b/.previous.app" "$b"/.install.*
rm -f "$b/pinrail" "$b/pinrail-host"
rmdir "$b" 2>/dev/null || true
rmdir "$d" "$HOME/.local/share/pinrail" 2>/dev/null || true
echo removed=1
}} </dev/null
"#,
        bin = crate::ssh_probe::BIN_DIR
    )
}

/// Whether the Pinrail app keeps its data on the server at `target`.
pub async fn has_app(ssh: &Path, shared: Vec<String>, target: &str) -> Result<bool, String> {
    let out = run(ssh, shared, target, &app_script(), "app=").await?;
    Ok(out == "yes")
}

/// Stops the host on the server at `target` and deletes Pinrail there.
pub async fn remove(ssh: &Path, shared: Vec<String>, target: &str) -> Result<(), String> {
    run(ssh, shared, target, &remove_script(), "removed=")
        .await
        .map(|_| ())
}

/// Runs `script` on the server, and returns what follows `key` in its
/// output. Without it, the script failed, and the error is the last line
/// it or `ssh` wrote.
pub(crate) async fn run(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    script: &str,
    key: &str,
) -> Result<String, String> {
    use tokio::io::AsyncWriteExt;
    let mut args = vec!["-o".to_string(), "BatchMode=yes".into(), "-T".into()];
    args.extend(shared);
    args.extend(["--".into(), target.into(), REMOTE.into()]);
    let mut child = tokio::process::Command::new(ssh)
        .args(&args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("ssh could not be run: {e}"))?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(script.as_bytes()).await;
    }
    let out = tokio::time::timeout(SCRIPT_FOR, child.wait_with_output())
        .await
        .map_err(|_| "The server did not finish in time.".to_string())?
        .map_err(|e| format!("ssh failed: {e}"))?;
    let stdout = String::from_utf8_lossy(&out.stdout);
    if let Some(value) = stdout.lines().find_map(|l| l.trim().strip_prefix(key)) {
        return Ok(value.to_string());
    }
    let said = String::from_utf8_lossy(&out.stderr);
    Err(said
        .lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .unwrap_or("The server's shell did not finish.")
        .to_string())
}
