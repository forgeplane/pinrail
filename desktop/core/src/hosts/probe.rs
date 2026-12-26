//! What a server has, read in one command over its shared SSH connection:
//! its system and CPU, Pinrail's programs there, whether the login shell
//! finds `pinrail`, lingering, its Tailscale addresses and the agents
//! installed.
//!
//! The command starts the person's login shell, so that it sees the `PATH`
//! their profile sets, and that shell runs a POSIX script read from
//! standard input. The script prints one `key=value` line per fact.
//!
//! On a server with Pinrail's host and lingering off, the script also runs
//! `loginctl enable-linger`, which many systems allow for one's own user,
//! so that the agents keep running after the person logs out.
//!
//! A Windows server is probed again with a PowerShell script, which prints
//! the same lines. That happens when the POSIX script does not run, as
//! with cmd.exe or PowerShell as the SSH server's shell, and when it runs
//! under Git Bash, MSYS or Cygwin, whose `uname` does not name the CPU of
//! the machine, and whose paths are not Windows ones.

use std::path::Path;
use std::time::Duration;

use serde::Serialize;

use super::ssh::{BIN_DIR, WINDOWS_BIN_DIR};

/// How long a probe may take in all.
const PROBE_FOR: Duration = Duration::from_secs(30);

/// What a server has.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct Probe {
    /// `uname -s`, such as `Linux`, or `Windows`
    pub system: String,
    /// `uname -m`, such as `x86_64`, or on Windows `x86_64` or `arm64`
    pub arch: String,
    /// Whether Pinrail runs on this system and CPU.
    pub supported: bool,
    pub user: String,
    pub home: String,
    /// `uname -n`, the name the machine has, such as `ubuntu-8gb-hel1-1`,
    /// or the computer's name on Windows
    pub hostname: String,
    /// The version `pinrail-host` installed by Pinrail reports, such as
    /// `0.7.0`.
    pub host_version: Option<String>,
    /// The public key of that host, in hex, once it has one.
    pub host_key: Option<String>,
    /// The `pinrail` the login shell finds, if it finds one.
    pub pinrail_path: Option<String>,
    /// The version that `pinrail` reports.
    pub pinrail_version: Option<String>,
    /// Whether the user's services keep running after they log out, where
    /// the system says.
    pub linger: Option<bool>,
    /// The server's Tailscale addresses.
    pub tailscale: Vec<String>,
    /// The agents the login shell finds.
    pub agents: Vec<FoundAgent>,
}

/// An agent found on a server.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FoundAgent {
    pub id: String,
    pub label: String,
    pub path: String,
}

/// Whether Pinrail runs on the system `uname -s` and CPU `uname -m` name,
/// or the Windows probe's.
pub fn supported(system: &str, arch: &str) -> bool {
    matches!(system, "Linux" | "Darwin" | "Windows")
        && matches!(arch, "x86_64" | "amd64" | "aarch64" | "arm64")
}

/// Whether `uname -s` names Windows as Git for Windows, MSYS2 or Cygwin
/// report it, such as `MINGW64_NT-10.0-26100-ARM64`.
pub fn posix_layer_on_windows(system: &str) -> bool {
    ["MINGW", "MSYS", "CYGWIN"]
        .iter()
        .any(|prefix| system.starts_with(prefix))
}

/// The script the server's shell runs: one block, which `sh` reads whole
/// before it runs it, with its input from `/dev/null`, so that no program
/// it starts reads the rest of the script, which arrives on standard
/// input.
pub fn script() -> String {
    let mut agents = String::new();
    for agent in pinrail_runtime::registry::all() {
        if let Some(binary) = agent.binaries.first() {
            agents.push_str(&format!(
                "p=$(command -v {binary} 2>/dev/null) && echo \"agent={} $p\"\n",
                agent.id
            ));
        }
    }
    format!(
        r#"{{
echo "system=$(uname -s)"
echo "arch=$(uname -m)"
echo "user=$(id -un)"
echo "home=$HOME"
echo "hostname=$(uname -n)"
bin="$HOME/{BIN_DIR}"
# the folders the host adds when it starts a program, as its
# probe::fallback does, so that an agent found here is one it can start
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"
# first, the PATH of an interactive login shell, which the host gives its
# agents: startup files often set it up only for an interactive shell
t=
if command -v timeout >/dev/null; then t="timeout 5"; fi
ipath=$(PINRAIL_ENV_PROBE=1 $t "${{SHELL:-/bin/sh}}" -l -i -c 'printf "\nPINRAIL-PATH=%s\n" "$PATH"' 2>/dev/null | sed -n 's/^PINRAIL-PATH=//p' | tail -n 1)
if [ -n "$ipath" ]; then PATH="$ipath:$PATH"; fi
if [ -x "$bin/pinrail-host" ]; then
  echo "host_version=$("$bin/pinrail-host" --version | head -n 1)"
  echo "host_key=$("$bin/pinrail-host" key 2>/dev/null | head -n 1)"
fi
if p=$(command -v pinrail); then
  echo "pinrail_path=$p"
  echo "pinrail_version=$(pinrail --version | head -n 1)"
fi
if command -v loginctl >/dev/null; then
  linger=$(loginctl show-user "$(id -un)" -p Linger --value)
  # agents on a server with Pinrail's host keep running after logout
  if [ "$linger" = no ] && [ -x "$bin/pinrail-host" ] && loginctl enable-linger >/dev/null 2>&1; then
    linger=$(loginctl show-user "$(id -un)" -p Linger --value)
  fi
  echo "linger=$linger"
fi
if command -v tailscale >/dev/null; then
  for a in $(tailscale ip); do echo "tailscale=$a"; done
fi
{agents}echo "end=1"
}} </dev/null 2>/dev/null
"#
    )
}

/// The PowerShell script that probes a Windows server, printing what
/// [`script`] prints. `pinrail-host` there finds programs on the `PATH`
/// of the system's and the user's settings, so the script looks for the
/// agents there and nowhere else.
pub fn windows_script() -> String {
    let mut agents = String::new();
    for agent in pinrail_runtime::registry::all() {
        if let Some(binary) = agent.binaries.first() {
            agents.push_str(&format!(
                "$p = Find '{binary}'; if ($p) {{ \"agent={} $p\" }}\n",
                agent.id
            ));
        }
    }
    format!(
        r#"$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
function Find($name) {{
  Get-Command $name -CommandType Application | Select-Object -First 1 -ExpandProperty Source
}}
# the PATH the host gives its programs, from the system's and the user's
# settings: an SSH session can have the system's part alone
$env:Path = @('Machine', 'User' | ForEach-Object {{ [Environment]::GetEnvironmentVariable('Path', $_) }}) -join ';'
"system=Windows"
# the machine's CPU, as the system's settings name it: a program under
# emulation, as an x64 Git Bash on ARM64 is, sees its own in its variables
$arch = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager\Environment').PROCESSOR_ARCHITECTURE
"arch=$(switch ($arch) {{ 'AMD64' {{ 'x86_64' }} 'ARM64' {{ 'arm64' }} default {{ "$arch".ToLower() }} }})"
"user=$env:USERNAME"
"home=$env:USERPROFILE"
"hostname=$env:COMPUTERNAME"
$h = Join-Path $env:LOCALAPPDATA '{WINDOWS_BIN_DIR}\pinrail-host.exe'
if (Test-Path -LiteralPath $h) {{
  "host_version=$(& $h --version | Select-Object -First 1)"
  "host_key=$(& $h key 2>$null | Select-Object -First 1)"
}}
$p = Find 'pinrail'
if ($p) {{
  "pinrail_path=$p"
  "pinrail_version=$(& $p --version | Select-Object -First 1)"
}}
$t = Find 'tailscale'
if (-not $t) {{
  $t = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
  if (-not (Test-Path -LiteralPath $t)) {{ $t = $null }}
}}
if ($t) {{ foreach ($a in (& $t ip)) {{ "tailscale=$a" }} }}
{agents}"end=1"
"#
    )
}

/// Reads the script's output.
pub fn parse(output: &str) -> Result<Probe, String> {
    let mut probe = Probe::default();
    let mut ended = false;
    for line in output.lines() {
        let Some((key, value)) = line.split_once('=') else {
            continue;
        };
        let value = value.trim();
        let some = || Some(value.to_string()).filter(|v| !v.is_empty());
        match key {
            "system" => probe.system = value.to_string(),
            "arch" => probe.arch = value.to_string(),
            "user" => probe.user = value.to_string(),
            "home" => probe.home = value.to_string(),
            "hostname" => probe.hostname = value.to_string(),
            "host_version" => {
                probe.host_version =
                    some().map(|v| v.strip_prefix("pinrail-host/").unwrap_or(&v).to_string())
            }
            "host_key" => {
                probe.host_key = pinrail_protocol::pairing::parse_key(value)
                    .map(|key| pinrail_protocol::pairing::key_text(&key))
            }
            "pinrail_path" => probe.pinrail_path = some(),
            "pinrail_version" => probe.pinrail_version = some(),
            "linger" => {
                probe.linger = match value {
                    "yes" => Some(true),
                    "no" => Some(false),
                    _ => None,
                }
            }
            "tailscale" if !value.is_empty() => probe.tailscale.push(value.to_string()),
            "agent" => {
                let Some((id, path)) = value.split_once(' ') else {
                    continue;
                };
                if let Some(spec) = pinrail_runtime::registry::find(id) {
                    probe.agents.push(FoundAgent {
                        id: spec.id.to_string(),
                        label: spec.label.to_string(),
                        path: path.to_string(),
                    });
                }
            }
            "end" => ended = true,
            _ => {}
        }
    }
    // PowerShell on Linux or macOS runs the Windows script too, and finds
    // no CPU in the settings of Windows
    let other = probe.system == "Windows" && probe.arch.is_empty();
    if !ended || probe.system.is_empty() || other {
        return Err("The host's shell did not finish the probe.".into());
    }
    probe.supported = supported(&probe.system, &probe.arch);
    Ok(probe)
}

/// Probes the server at `target` through its shared connection, with the
/// options `shared` gives, using `ssh`.
pub async fn probe(ssh: &Path, shared: Vec<String>, target: &str) -> Result<Probe, String> {
    let late = "The host did not answer the probe in time.";
    let out = super::ssh::script(ssh, shared.clone(), target, &script(), PROBE_FOR, late).await?;
    let posix = parse(&out.stdout).map_err(|error| said(error, &out));
    if matches!(&posix, Ok(probe) if !posix_layer_on_windows(&probe.system)) {
        return posix;
    }
    // a Windows server, or one whose shell does not run the POSIX script
    let out =
        super::ssh::powershell(ssh, shared, target, &windows_script(), PROBE_FOR, late).await?;
    match parse(&out.stdout) {
        Ok(probe) => Ok(probe),
        // not Windows after all: what the POSIX script met says more
        Err(_) if posix.is_err() => posix,
        Err(error) => Err(said(error, &out)),
    }
}

/// `error`, with the last line `ssh` or the server's shell wrote.
fn said(error: String, out: &super::ssh::Output) -> String {
    match out.last_error() {
        Some(line) => format!("{error} ssh said: {line}"),
        None => error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_output_reads_into_what_the_server_has() {
        let probe = parse(&format!(
            "system=Linux\narch=x86_64\nuser=dev\nhome=/home/dev\nhostname=box\n\
             host_version=pinrail-host/0.7.0\nhost_key={}\npinrail_path=/home/dev/.local/bin/pinrail\n\
             pinrail_version=pinrail 0.7.0\nlinger=no\ntailscale=100.101.2.3\n\
             tailscale=fd7a::1\nagent=claude-code /usr/bin/claude\nagent=unknown /x\nend=1\n",
            "ab".repeat(32)
        ))
        .unwrap();
        assert_eq!(
            probe,
            Probe {
                system: "Linux".into(),
                arch: "x86_64".into(),
                supported: true,
                user: "dev".into(),
                home: "/home/dev".into(),
                hostname: "box".into(),
                host_version: Some("0.7.0".into()),
                host_key: Some("ab".repeat(32)),
                pinrail_path: Some("/home/dev/.local/bin/pinrail".into()),
                pinrail_version: Some("pinrail 0.7.0".into()),
                linger: Some(false),
                tailscale: vec!["100.101.2.3".into(), "fd7a::1".into()],
                agents: vec![FoundAgent {
                    id: "claude-code".into(),
                    label: "Claude Code".into(),
                    path: "/usr/bin/claude".into(),
                }],
            }
        );
    }

    #[test]
    fn a_probe_cut_short_is_refused() {
        assert!(parse("system=Linux\narch=x86_64\n").is_err());
        assert!(parse("").is_err());
    }

    /// PowerShell also runs on Linux and macOS, where the Windows script
    /// finds none of the settings it reads.
    #[test]
    fn powershell_on_another_system_is_not_a_windows_server() {
        let output = "system=Windows\narch=\nuser=\nhome=\nhostname=\nend=1\n";
        assert!(parse(output).is_err(), "{:?}", parse(output));
    }

    #[test]
    fn only_linux_macos_and_windows_on_x86_64_and_arm64_are_supported() {
        assert!(supported("Linux", "x86_64"));
        assert!(supported("Linux", "aarch64"));
        assert!(supported("Darwin", "arm64"));
        assert!(supported("Windows", "x86_64"));
        assert!(supported("Windows", "arm64"));
        assert!(!supported("FreeBSD", "amd64"));
        assert!(!supported("Linux", "armv7l"));
        assert!(!supported("Windows", "x86"));
        // what Git Bash's uname says is not the Windows probe's system
        assert!(!supported("MINGW64_NT-10.0-26100-ARM64", "x86_64"));
    }

    #[test]
    fn the_posix_layers_of_windows_are_recognised_by_their_system() {
        assert!(posix_layer_on_windows("MINGW64_NT-10.0-26100-ARM64"));
        assert!(posix_layer_on_windows("MSYS_NT-10.0-19045"));
        assert!(posix_layer_on_windows("CYGWIN_NT-10.0-19045"));
        assert!(!posix_layer_on_windows("Linux"));
        assert!(!posix_layer_on_windows("Darwin"));
        assert!(!posix_layer_on_windows("Windows"));
    }

    #[test]
    fn the_windows_output_reads_into_what_the_server_has() {
        let probe = parse(
            "system=Windows\r\narch=arm64\r\nuser=dev\r\nhome=C:\\Users\\dev\r\n\
             hostname=PINRAIL-WIN\r\nagent=claude-code C:\\Users\\dev\\.local\\bin\\claude.exe\r\n\
             tailscale=100.67.219.85\r\nend=1\r\n",
        )
        .unwrap();
        assert_eq!(probe.system, "Windows");
        assert_eq!(probe.arch, "arm64");
        assert!(probe.supported);
        assert_eq!(probe.home, r"C:\Users\dev");
        assert_eq!(probe.hostname, "PINRAIL-WIN");
        assert_eq!(probe.linger, None);
        assert_eq!(probe.tailscale, ["100.67.219.85"]);
        assert_eq!(probe.agents[0].path, r"C:\Users\dev\.local\bin\claude.exe");
    }

    #[test]
    fn the_windows_script_has_no_control_characters_but_newlines() {
        let script = windows_script();
        let found: Vec<_> = script
            .lines()
            .filter(|line| line.chars().any(char::is_control))
            .collect();
        assert!(found.is_empty(), "{found:?}");
        assert!(script.contains(r"'Tailscale\tailscale.exe'"));
    }

    /// The remote command as OpenSSH runs it with cmd.exe, its default
    /// shell, with the script on its standard input.
    #[cfg(windows)]
    #[test]
    fn the_windows_script_runs_through_the_remote_command() {
        let out = std::process::Command::new("cmd")
            .args(["/C", &crate::hosts::ssh::powershell_remote()])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                child
                    .stdin
                    .take()
                    .unwrap()
                    .write_all(windows_script().as_bytes())?;
                child.wait_with_output()
            })
            .unwrap();
        let probe = parse(&String::from_utf8_lossy(&out.stdout)).unwrap();
        assert_eq!(probe.system, "Windows");
        assert!(probe.supported, "{probe:?}");
        assert_eq!(probe.home, std::env::var("USERPROFILE").unwrap());
        assert_eq!(probe.user, std::env::var("USERNAME").unwrap());
    }

    #[test]
    fn the_script_runs_in_sh_and_ends_with_its_marker() {
        let out = std::process::Command::new("sh")
            .arg("-s")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                child.stdin.take().unwrap().write_all(script().as_bytes())?;
                child.wait_with_output()
            })
            .unwrap();
        let probe = parse(&String::from_utf8_lossy(&out.stdout)).unwrap();
        assert!(!probe.system.is_empty());
        assert!(!probe.user.is_empty());
        assert!(!probe.hostname.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn an_agent_in_the_home_bin_folder_is_found_when_the_path_leaves_it_out() {
        use std::os::unix::fs::PermissionsExt;
        // as Claude Code's installer leaves it, with a PATH that leaves
        // ~/.local/bin out, where the host still starts it from
        // an agent not installed in the system's folders, which come first
        let agent = pinrail_runtime::registry::all()
            .iter()
            .find(|a| {
                a.binaries.first().is_some_and(|b| {
                    ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
                        .iter()
                        .all(|dir| !Path::new(dir).join(b).exists())
                })
            })
            .expect("an agent this computer does not have");
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join(".local/bin");
        std::fs::create_dir_all(&bin).unwrap();
        let program = bin.join(agent.binaries[0]);
        std::fs::write(&program, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let out = std::process::Command::new("/bin/sh")
            .arg("-s")
            .env_clear()
            .env("HOME", home.path())
            .env("PATH", "/usr/bin:/bin")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                child.stdin.take().unwrap().write_all(script().as_bytes())?;
                child.wait_with_output()
            })
            .unwrap();
        let probe = parse(&String::from_utf8_lossy(&out.stdout)).unwrap();
        let found = probe.agents.iter().find(|a| a.id == agent.id);
        assert_eq!(
            found.map(|a| a.path.as_str()),
            Some(&*program.to_string_lossy()),
            "{probe:?}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn an_agent_on_the_interactive_shell_s_path_is_found() {
        use std::os::unix::fs::PermissionsExt;
        // a folder that ~/.bashrc adds only for an interactive shell, as
        // `mise activate` or nvm does, past its check that returns early
        // an agent not installed in the system's folders, which come first
        let agent = pinrail_runtime::registry::all()
            .iter()
            .find(|a| {
                a.binaries.first().is_some_and(|b| {
                    ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"]
                        .iter()
                        .all(|dir| !Path::new(dir).join(b).exists())
                })
            })
            .expect("an agent this computer does not have");
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join("tools");
        std::fs::write(
            home.path().join(".profile"),
            "[ -n \"$BASH\" ] && . \"$HOME/.bashrc\"\n",
        )
        .unwrap();
        std::fs::write(
            home.path().join(".bashrc"),
            "[ -z \"$PS1\" ] && return\nexport PATH=\"$HOME/tools:$PATH\"\n",
        )
        .unwrap();
        std::fs::create_dir_all(&bin).unwrap();
        let program = bin.join(agent.binaries[0]);
        std::fs::write(&program, "#!/bin/sh\n").unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let out = std::process::Command::new("/bin/sh")
            .arg("-s")
            .env_clear()
            .env("HOME", home.path())
            .env("SHELL", "/bin/bash")
            .env("PATH", "/usr/bin:/bin")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                child.stdin.take().unwrap().write_all(script().as_bytes())?;
                child.wait_with_output()
            })
            .unwrap();
        let probe = parse(&String::from_utf8_lossy(&out.stdout)).unwrap();
        let found = probe.agents.iter().find(|a| a.id == agent.id);
        assert_eq!(
            found.map(|a| a.path.as_str()),
            Some(&*program.to_string_lossy()),
            "{probe:?}"
        );
    }
}
