//! Which network this computer is on, named by its default gateway, and
//! when that changes, for the link to remember the route that works on
//! each network and to look for a better one when the network changes.

use std::sync::OnceLock;
use std::time::Duration;

use tokio::sync::watch;

/// How often the default gateway is read.
const CHECK_EVERY: Duration = Duration::from_secs(5);

static CURRENT: OnceLock<watch::Sender<Option<String>>> = OnceLock::new();

/// The network as it changes: its default gateway, or `None` when there
/// is none or it cannot be read. Starts following it at the first call,
/// which must be made in a runtime.
pub fn watch() -> watch::Receiver<Option<String>> {
    CURRENT
        .get_or_init(|| {
            let (sender, _) = watch::channel(gateway());
            let follow = sender.clone();
            tokio::spawn(async move {
                let mut every = tokio::time::interval(CHECK_EVERY);
                every.tick().await;
                loop {
                    every.tick().await;
                    let Ok(now) = tokio::task::spawn_blocking(gateway).await else {
                        continue;
                    };
                    follow.send_if_modified(|was| {
                        let changed = *was != now;
                        *was = now;
                        changed
                    });
                }
            });
            sender
        })
        .subscribe()
}

/// The default gateway, read now.
pub fn gateway() -> Option<String> {
    #[cfg(target_os = "linux")]
    {
        linux_gateway(&std::fs::read_to_string("/proc/net/route").ok()?)
    }
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("/sbin/route")
            .args(["-n", "get", "default"])
            .stderr(std::process::Stdio::null())
            .output()
            .ok()?;
        macos_gateway(&String::from_utf8_lossy(&output.stdout))
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        None
    }
}

/// The gateway in what `route -n get default` printed.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn macos_gateway(printed: &str) -> Option<String> {
    printed
        .lines()
        .find_map(|line| line.trim().strip_prefix("gateway:"))
        .map(|gateway| gateway.trim().to_string())
        .filter(|gateway| !gateway.is_empty())
}

/// The gateway of the default route in `/proc/net/route`, whose addresses
/// are hexadecimal in the machine's byte order.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn linux_gateway(table: &str) -> Option<String> {
    table.lines().skip(1).find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.get(1) != Some(&"00000000") {
            return None;
        }
        let gateway = u32::from_str_radix(fields.get(2)?, 16).ok()?;
        Some(std::net::Ipv4Addr::from(gateway.to_le_bytes()).to_string())
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_gateway_is_read_from_route_and_from_the_routing_table() {
        let printed = "   route to: default\ndestination: default\n       mask: default\n    \
                       gateway: 192.168.1.1\n  interface: en0\n";
        assert_eq!(macos_gateway(printed).as_deref(), Some("192.168.1.1"));
        assert_eq!(
            macos_gateway("route: writing to routing socket: not in table\n"),
            None
        );
        let table = "Iface\tDestination\tGateway \tFlags\n\
                     eth0\t0001A8C0\t00000000\t0001\n\
                     eth0\t00000000\t0101A8C0\t0003\n";
        assert_eq!(linux_gateway(table).as_deref(), Some("192.168.1.1"));
        assert_eq!(linux_gateway("Iface\tDestination\tGateway\n"), None);
    }
}
