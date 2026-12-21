//! Pairing this computer with a server over SSH: the server's host learns
//! this computer's public key, and the core the host's. SSH has proved who
//! the person is, so there is no code to compare.

use std::path::Path;

use pinrail_channel::PublicKey;
use pinrail_host_client::pairing;

use super::device::device_name;
use super::ssh::{DATA, run};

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

/// Pairs the device whose key is `device` with the host on the server at
/// `target`, and gives the host's public key, in hex.
pub async fn pair(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    device: &PublicKey,
) -> Result<String, String> {
    let script = script(device, &device_name());
    let answer = run(ssh, shared, target, &script, "paired=").await?;
    serde_json::from_str::<serde_json::Value>(&answer)
        .ok()
        .and_then(|answer| pairing::parse_key(answer["key"].as_str()?))
        .map(|key| pairing::key_text(&key))
        .ok_or_else(|| "The server's host gave no key.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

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
