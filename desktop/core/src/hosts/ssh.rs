//! What the remote host code shares: where Pinrail keeps its programs and
//! its data on a server, and how a script runs there over the server's
//! shared SSH connection.

use std::path::Path;
use std::time::Duration;

/// Where Pinrail installs its programs on a server, under the home folder.
pub const BIN_DIR: &str = ".local/share/pinrail/bin";

/// The host's data folder, as `pinrail-host` finds it.
pub(crate) const DATA: &str =
    r#"d="${PINRAIL_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pinrail}""#;

/// The remote command: the login shell, which then runs `sh` on the
/// script it reads from standard input. `sh -c` first, since the person's
/// shell may not be a POSIX one.
const REMOTE: &str = r#"exec sh -c 'exec "${SHELL:-/bin/sh}" -l -c "exec sh -s"'"#;

/// What a script printed on the server.
pub(crate) struct Output {
    pub stdout: String,
    pub stderr: String,
}

impl Output {
    /// The last line written on standard error, which says why the script
    /// or `ssh` failed.
    pub fn last_error(&self) -> Option<&str> {
        self.stderr.lines().map(str::trim).rfind(|l| !l.is_empty())
    }
}

/// Runs `script` in the person's login shell on the server at `target`,
/// through its shared connection with the options `shared` gives, using
/// `ssh`. `late` is the error when it takes longer than `within`.
pub(crate) async fn script(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    script: &str,
    within: Duration,
    late: &str,
) -> Result<Output, String> {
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
    let out = tokio::time::timeout(within, child.wait_with_output())
        .await
        .map_err(|_| late.to_string())?
        .map_err(|e| format!("ssh failed: {e}"))?;
    Ok(Output {
        stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    })
}

/// How long a script that changes the server may take: the host has 15
/// seconds to exit.
const CHANGE_FOR: Duration = Duration::from_secs(60);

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
    let out = self::script(
        ssh,
        shared,
        target,
        script,
        CHANGE_FOR,
        "The server did not finish in time.",
    )
    .await?;
    if let Some(value) = out.stdout.lines().find_map(|l| l.trim().strip_prefix(key)) {
        return Ok(value.to_string());
    }
    Err(out
        .last_error()
        .unwrap_or("The server's shell did not finish.")
        .to_string())
}
