//! The Windows Defender Firewall rule that lets devices reach the direct
//! port, from the local network and Tailscale only.

/// The addresses devices may connect from: the local subnet, and
/// Tailscale's IPv4 and IPv6 ranges. A public address stays blocked.
#[cfg(windows)]
const REMOTE: &str = "LocalSubnet,100.64.0.0/10,fd7a:115c:a1e0::/48";

/// The rule's name, which names the port too, so that whether the rule
/// for a port exists is read from `netsh`'s exit code, in any language.
#[cfg(windows)]
fn name(port: u16) -> String {
    format!("Pinrail host (TCP {port})")
}

/// Runs `netsh advfirewall firewall` with `args`, without a console
/// window, and says whether it succeeded.
#[cfg(windows)]
fn netsh(args: &[String]) -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    std::process::Command::new("netsh")
        .args(["advfirewall", "firewall"])
        .args(args)
        .stdin(std::process::Stdio::null())
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .is_ok_and(|out| out.status.success())
}

/// Allows connections to the TCP `port` through Windows Defender
/// Firewall, from the local subnet and Tailscale, in every profile, since
/// Windows often puts a local network in the Public one. Adding the rule
/// needs an administrator: otherwise, gives why connections may be
/// blocked, with the command an administrator can run. A rule there
/// already is kept.
#[cfg(windows)]
pub fn allow(port: u16) -> Result<(), String> {
    let name = name(port);
    if netsh(&["show".into(), "rule".into(), format!("name={name}")]) {
        return Ok(());
    }
    let rule = [
        "add".to_string(),
        "rule".into(),
        format!("name={name}"),
        "dir=in".into(),
        "action=allow".into(),
        "protocol=TCP".into(),
        format!("localport={port}"),
        format!("remoteip={REMOTE}"),
        "profile=any".into(),
    ];
    if netsh(&rule) {
        return Ok(());
    }
    Err(format!(
        "Windows Defender Firewall may block devices from port {port}, and only an \
         administrator can allow them. In a terminal opened as an administrator, run:\n\n  \
         netsh advfirewall firewall add rule name=\"{name}\" dir=in action=allow protocol=TCP \
         localport={port} remoteip={REMOTE} profile=any"
    ))
}

/// Unix leaves the firewall to the person.
#[cfg(not(windows))]
pub fn allow(_port: u16) -> Result<(), String> {
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    fn elevated() -> bool {
        std::process::Command::new("net")
            .arg("session")
            .output()
            .is_ok_and(|out| out.status.success())
    }

    fn rule_exists(port: u16) -> bool {
        std::process::Command::new("netsh")
            .args(["advfirewall", "firewall", "show", "rule"])
            .arg(format!("name=Pinrail host (TCP {port})"))
            .output()
            .is_ok_and(|out| out.status.success())
    }

    /// Over SSH, Windows cannot ask on the desktop whether to let devices
    /// reach the port, and blocks them.
    #[test]
    fn listening_adds_a_firewall_rule_for_the_port_when_it_can() {
        let port = 47999;
        let allowed = allow(port);
        if elevated() {
            assert_eq!(allowed, Ok(()));
            assert!(rule_exists(port));
            // a rule there already is kept
            assert_eq!(allow(port), Ok(()));
            let _ = std::process::Command::new("netsh")
                .args(["advfirewall", "firewall", "delete", "rule"])
                .arg(format!("name=Pinrail host (TCP {port})"))
                .output();
        } else {
            assert!(allowed.unwrap_err().contains("netsh advfirewall"));
        }
    }
}
