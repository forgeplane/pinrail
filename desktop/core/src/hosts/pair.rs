//! Pairing this computer with a server over SSH: the server's host learns
//! this computer's public key, and the core the host's. SSH has proved who
//! the person is, so there is no code to compare.

use std::path::Path;

use pinrail_channel::PublicKey;
use pinrail_host_client::pairing;

use super::device::device_name;
use super::ssh::{DATA, run, run_powershell};
use super::uninstall::WINDOWS_DATA;

/// Prints `paired=` and what `pinrail-host pair` answers.
fn script(device: &PublicKey, name: &str) -> String {
    format!(
        r#"{{
set -e
{DATA}
p=$("$HOME/{bin}/pinrail-host" pair --data-dir "$d" --device {device} --name '{name}')
echo "paired=$p"
}} </dev/null
"#,
        bin = crate::hosts::ssh::BIN_DIR,
        device = pairing::key_text(device),
        name = name.replace('\'', r"'\''"),
    )
}

/// [`script`], for a Windows server.
fn windows_script(device: &PublicKey, name: &str) -> String {
    // PowerShell ends a quoted text at a curly quote too, and Windows
    // PowerShell passes a double quote on only after a backslash
    let mut quoted = String::new();
    for c in name.chars() {
        match c {
            '\'' | '\u{2018}'..='\u{201b}' => quoted.extend([c, c]),
            '"' => quoted.push_str("\\\""),
            _ => quoted.push(c),
        }
    }
    format!(
        "{WINDOWS_DATA}\n\
         $h = Join-Path $env:LOCALAPPDATA '{bin}\\pinrail-host.exe'\n\
         $p = & $h pair --data-dir $d --device {device} --name '{quoted}'\n\
         if ($LASTEXITCODE -eq 0) {{ \"paired=$p\" }}\n",
        bin = crate::hosts::ssh::WINDOWS_BIN_DIR,
        device = pairing::key_text(device),
    )
}

/// Pairs the device whose key is `device` with the host on the server at
/// `target`, a Windows one when `windows`, and gives the host's public
/// key, in hex.
pub async fn pair(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    device: &PublicKey,
    windows: bool,
) -> Result<String, String> {
    let name = device_name();
    let answer = if windows {
        let script = windows_script(device, &name);
        run_powershell(ssh, shared, target, &script, "paired=").await?
    } else {
        run(ssh, shared, target, &script(device, &name), "paired=").await?
    };
    serde_json::from_str::<serde_json::Value>(&answer)
        .ok()
        .and_then(|answer| pairing::parse_key(answer["key"].as_str()?))
        .map(|key| pairing::key_text(&key))
        .ok_or_else(|| "The server's host gave no key.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_quoted_for_powershell() {
        let script = windows_script(&[1; 32], "Ann\u{2019}s \"Mac\" $HOME");
        assert!(
            script.contains("--name 'Ann\u{2019}\u{2019}s \\\"Mac\\\" $HOME'"),
            "{script}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn the_name_reaches_the_host_as_it_is() {
        use std::os::unix::fs::PermissionsExt;
        let home = tempfile::tempdir().unwrap();
        let bin = home.path().join(crate::hosts::ssh::BIN_DIR);
        std::fs::create_dir_all(&bin).unwrap();
        let host = bin.join("pinrail-host");
        // prints the argument after --name
        std::fs::write(&host, "#!/bin/sh\nprintf %s \"$7\"\n").unwrap();
        std::fs::set_permissions(&host, std::fs::Permissions::from_mode(0o755)).unwrap();
        let name = r#"Ann's "Mac" $HOME `id`; \ é"#;
        let out = std::process::Command::new("sh")
            .args(["-c", &script(&[1; 32], name)])
            .env("HOME", home.path())
            .output()
            .unwrap();
        assert_eq!(
            String::from_utf8_lossy(&out.stdout),
            format!("paired={name}\n")
        );
    }
}
