//! What the remote host code shares: where Pinrail keeps its programs and
//! its data on a server, and how a script runs there over the server's
//! shared SSH connection.

use std::path::Path;
use std::time::Duration;

/// Where Pinrail installs its programs on a server, under the home folder.
pub const BIN_DIR: &str = ".local/share/pinrail/bin";

/// Where Pinrail installs its programs on a Windows server, under
/// `%LOCALAPPDATA%`: in the host's data folder there, as [`BIN_DIR`] is
/// on Linux.
pub const WINDOWS_BIN_DIR: &str = r"dev.pinrail.desktop\bin";

/// The host's data folder, as `pinrail-host` finds it.
pub(crate) const DATA: &str =
    r#"d="${PINRAIL_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/pinrail}""#;

/// The remote command: the login shell, which then runs `sh` on the
/// script it reads from standard input. `sh -c` first, since the person's
/// shell may not be a POSIX one.
const REMOTE: &str = r#"exec sh -c 'exec "${SHELL:-/bin/sh}" -l -c "exec sh -s"'"#;

/// The remote command that runs a PowerShell script read from standard
/// input, on a Windows server. Windows PowerShell is on every Windows
/// machine, and the command works whether the SSH server's shell is
/// cmd.exe, PowerShell or Git Bash. The script itself would make the
/// command too long for cmd.exe, so a short script, passed encoded, reads
/// it.
pub(crate) fn powershell_remote() -> String {
    encoded_powershell(
        "[Console]::InputEncoding = [Text.UTF8Encoding]::new($false); \
         Invoke-Expression ([Console]::In.ReadToEnd())",
    )
}

/// The remote command that runs the short PowerShell `script` on a Windows
/// server, passed encoded, so that no shell changes it. A program the
/// script runs reads and writes the session's standard input and output
/// as they are.
pub(crate) fn encoded_powershell(script: &str) -> String {
    use base64::Engine;
    let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    format!(
        "powershell -NoProfile -NonInteractive -EncodedCommand {}",
        base64::engine::general_purpose::STANDARD.encode(utf16)
    )
}

/// The command that runs `program`, which is `ssh` or `scp`, without a
/// console window of its own on Windows, where the app has no console.
pub(crate) fn command(program: &Path) -> tokio::process::Command {
    #[cfg_attr(unix, allow(unused_mut))]
    let mut command = tokio::process::Command::new(program);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    command
}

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
    run_on(ssh, shared, target, REMOTE, script, within, late).await
}

/// Runs the PowerShell `script` on the Windows server at `target`, as
/// [`script`] runs a POSIX one.
pub(crate) async fn powershell(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    script: &str,
    within: Duration,
    late: &str,
) -> Result<Output, String> {
    run_on(
        ssh,
        shared,
        target,
        &powershell_remote(),
        script,
        within,
        late,
    )
    .await
}

/// The `scp` beside `ssh` when `ssh` is a path and one is there, else the
/// one on the `PATH`.
fn scp_beside(ssh: &Path) -> std::path::PathBuf {
    let name = if cfg!(windows) { "scp.exe" } else { "scp" };
    ssh.parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(|dir| dir.join(name))
        .filter(|scp| scp.is_file())
        .unwrap_or_else(|| std::path::PathBuf::from(name))
}

/// The destination `path` on the server at `target` as `scp` takes it. An
/// IPv6 address goes in brackets, so that its colons are not read as the
/// one before the path.
fn scp_destination(target: &str, path: &str) -> String {
    let (user, host) = match target.rsplit_once('@') {
        Some((user, host)) => (Some(user), host),
        None => (None, target),
    };
    let host = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    match user {
        Some(user) => format!("{user}@{host}:{path}"),
        None => format!("{host}:{path}"),
    }
}

/// Copies `file` to `path`, relative to the home folder, on the server at
/// `target` with `scp`, which runs `ssh` with the options `shared` gives,
/// so that it uses the same shared connection. `late` is the error when it
/// takes longer than `within`.
pub(crate) async fn copy_to(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    file: &Path,
    path: &str,
    within: Duration,
    late: &str,
) -> Result<(), String> {
    let mut args = vec![
        "-q".to_string(),
        "-S".into(),
        ssh.to_string_lossy().into_owned(),
        "-o".into(),
        "BatchMode=yes".into(),
    ];
    args.extend(shared);
    args.extend([
        "--".into(),
        file.to_string_lossy().into_owned(),
        scp_destination(target, path),
    ]);
    let out = command(&scp_beside(ssh))
        .args(&args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(within, out)
        .await
        .map_err(|_| late.to_string())?
        .map_err(|e| format!("scp could not be run: {e}"))?;
    if out.status.success() {
        return Ok(());
    }
    let output = Output {
        stdout: String::new(),
        stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
    };
    Err(output
        .last_error()
        .unwrap_or("scp could not copy the file.")
        .to_string())
}

/// Runs `remote` on the server at `target`, with `script` on its standard
/// input.
async fn run_on(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    remote: &str,
    script: &str,
    within: Duration,
    late: &str,
) -> Result<Output, String> {
    use tokio::io::AsyncWriteExt;
    let mut args = vec!["-o".to_string(), "BatchMode=yes".into(), "-T".into()];
    args.extend(shared);
    args.extend(["--".into(), target.into(), remote.into()]);
    let mut child = command(ssh)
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
    let late = "The server did not finish in time.";
    let out = self::script(ssh, shared, target, script, CHANGE_FOR, late).await?;
    value_of(&out, key)
}

/// Runs the PowerShell `script` on a Windows server, and returns what
/// follows `key` in its output, as [`run`] does.
pub(crate) async fn run_powershell(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    script: &str,
    key: &str,
) -> Result<String, String> {
    let late = "The server did not finish in time.";
    let out = powershell(ssh, shared, target, script, CHANGE_FOR, late).await?;
    value_of(&out, key)
}

/// What follows `key` in `out`, or the last error line.
fn value_of(out: &Output, key: &str) -> Result<String, String> {
    if let Some(value) = out.stdout.lines().find_map(|l| l.trim().strip_prefix(key)) {
        return Ok(value.to_string());
    }
    Err(out
        .last_error()
        .unwrap_or("The server's shell did not finish.")
        .to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_ipv6_address_goes_in_brackets_for_scp() {
        assert_eq!(scp_destination("dev@box", "a.zip"), "dev@box:a.zip");
        assert_eq!(scp_destination("box", "a.zip"), "box:a.zip");
        assert_eq!(
            scp_destination("dev@fd7a::1", "a.zip"),
            "dev@[fd7a::1]:a.zip"
        );
        assert_eq!(scp_destination("[fd7a::1]", "a.zip"), "[fd7a::1]:a.zip");
    }
}
