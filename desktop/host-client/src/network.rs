//! Which network this computer is on, named by its default gateway, the
//! interface that reaches it and this computer's addresses, and when that
//! changes, for the link to remember the route that works on
//! each network and to look for a better one when the network changes.

use std::net::IpAddr;
use std::sync::OnceLock;
use std::time::Duration;

use tokio::sync::watch;

/// How often the network is read.
const CHECK_EVERY: Duration = Duration::from_secs(5);

static CURRENT: OnceLock<watch::Sender<Option<String>>> = OnceLock::new();

/// The network as it changes, as [`named`] names it, or `None` when there
/// is none or it cannot be read. Starts following it at the first call,
/// which must be made in a runtime, and reads it only while something
/// watches it.
pub fn watch() -> watch::Receiver<Option<String>> {
    let mut fresh = false;
    let sender = CURRENT.get_or_init(|| {
        fresh = true;
        let (sender, _) = watch::channel(read_now());
        let follow = sender.clone();
        tokio::spawn(async move {
            let mut every = tokio::time::interval(CHECK_EVERY);
            loop {
                every.tick().await;
                if follow.receiver_count() == 0 {
                    continue;
                }
                let Ok(now) = tokio::task::spawn_blocking(current).await else {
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
    });
    // read again when watching starts after a while without
    if !fresh && sender.receiver_count() == 0 {
        sender.send_replace(read_now());
    }
    sender.subscribe()
}

/// The network read now, from async code: off the runtime's threads where
/// the runtime has several.
fn read_now() -> Option<String> {
    match tokio::runtime::Handle::try_current().map(|h| h.runtime_flavor()) {
        Ok(tokio::runtime::RuntimeFlavor::MultiThread) => tokio::task::block_in_place(current),
        _ => current(),
    }
}

/// The network this computer is on now.
fn current() -> Option<String> {
    named(gateway(), &crate::interfaces::addresses())
}

/// The name of the network with this default gateway, where this computer
/// has `addresses`. A VPN such as Tailscale leaves the gateway as it is,
/// and shows in the addresses alone. IPv6 addresses other than Tailscale's
/// are left out, as the system replaces them every few hours on the same
/// network.
fn named(gateway: Option<String>, addresses: &[IpAddr]) -> Option<String> {
    let mut parts: Vec<String> = addresses
        .iter()
        .filter(|ip| ip.is_ipv4() || crate::interfaces::network(ip) == "tailscale")
        .map(IpAddr::to_string)
        .collect();
    parts.sort();
    parts.dedup();
    parts.splice(0..0, gateway);
    (!parts.is_empty()).then(|| parts.join(" "))
}

/// Says that the network is now `name`, for a test.
#[cfg(test)]
pub(crate) fn change_to(name: &str) {
    if let Some(sender) = CURRENT.get() {
        sender.send_replace(Some(name.to_string()));
    }
}

/// How many watch the network now.
pub fn watchers() -> usize {
    CURRENT.get().map_or(0, watch::Sender::receiver_count)
}

/// The default gateway and its interface, as `192.168.1.1%en0`, read now.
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

/// The gateway and its interface in what `route -n get default` printed.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn macos_gateway(printed: &str) -> Option<String> {
    let field = |name: &str| {
        printed
            .lines()
            .find_map(|line| line.trim().strip_prefix(name))
            .map(|value| value.trim().to_string())
            .filter(|value| !value.is_empty())
    };
    let gateway = field("gateway:")?;
    Some(match field("interface:") {
        Some(interface) => format!("{gateway}%{interface}"),
        None => gateway,
    })
}

/// The gateway and interface of the default route in `/proc/net/route`,
/// whose addresses are hexadecimal in the machine's byte order. A default
/// route has both its destination and its mask zero.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn linux_gateway(table: &str) -> Option<String> {
    table.lines().skip(1).find_map(|line| {
        let fields: Vec<&str> = line.split_whitespace().collect();
        if fields.get(1) != Some(&"00000000") || fields.get(7).is_some_and(|m| *m != "00000000") {
            return None;
        }
        let gateway = u32::from_str_radix(fields.get(2)?, 16).ok()?;
        let gateway = std::net::Ipv4Addr::from(gateway.to_le_bytes());
        Some(format!("{gateway}%{}", fields.first()?))
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turning_a_vpn_on_or_off_changes_the_network() {
        let gateway = || Some("192.168.1.1%en0".to_string());
        let on = |addresses: &[&str]| {
            let addresses: Vec<IpAddr> = addresses.iter().map(|a| a.parse().unwrap()).collect();
            named(gateway(), &addresses)
        };
        let lan = on(&["192.168.1.20"]);
        let with_tailscale = on(&["100.78.11.44", "fd7a:115c:a1e0::1", "192.168.1.20"]);
        assert_ne!(lan, with_tailscale);
        // the order the interfaces are listed in does not count, nor does
        // an IPv6 address that the system replaces now and then
        assert_eq!(
            on(&[
                "192.168.1.20",
                "2a02:587::1",
                "100.78.11.44",
                "fd7a:115c:a1e0::1"
            ]),
            with_tailscale
        );
        assert_eq!(named(None, &[]), None);
    }

    #[test]
    fn the_gateway_is_read_from_route_and_from_the_routing_table() {
        let printed = "   route to: default\ndestination: default\n       mask: default\n    \
                       gateway: 192.168.1.1\n  interface: en0\n";
        assert_eq!(macos_gateway(printed).as_deref(), Some("192.168.1.1%en0"));
        assert_eq!(
            macos_gateway("route: writing to routing socket: not in table\n"),
            None
        );
        let table = "Iface\tDestination\tGateway \tFlags\tRefCnt\tUse\tMetric\tMask\n\
                     eth0\t0001A8C0\t00000000\t0001\t0\t0\t0\t00FFFFFF\n\
                     wg0\t00000000\t0102A8C0\t0003\t0\t0\t0\t00000080\n\
                     eth0\t00000000\t0101A8C0\t0003\t0\t0\t0\t00000000\n";
        // a route to half the addresses is not the default one
        assert_eq!(linux_gateway(table).as_deref(), Some("192.168.1.1%eth0"));
        assert_eq!(linux_gateway("Iface\tDestination\tGateway\n"), None);
    }
}
