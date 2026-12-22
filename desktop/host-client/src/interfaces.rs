//! The addresses of this machine's interfaces, and the network each is on,
//! for the direct listeners and for the address the app shows.

use std::net::IpAddr;

/// The network an address is on: `tailscale`, `lan` or `other`.
pub fn network(ip: &IpAddr) -> &'static str {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            if a == 100 && (64..128).contains(&b) {
                "tailscale"
            } else if v4.is_private() {
                "lan"
            } else {
                "other"
            }
        }
        IpAddr::V6(v6) => {
            let s = v6.segments();
            if s[0] == 0xfd7a && s[1] == 0x115c && s[2] == 0xa1e0 {
                "tailscale"
            } else if s[0] & 0xfe00 == 0xfc00 {
                "lan"
            } else {
                "other"
            }
        }
    }
}

/// The addresses of this machine's interfaces that a device could reach,
/// without loopback and link-local addresses: Tailscale's first, then the
/// LAN's, then the rest.
pub fn addresses() -> Vec<IpAddr> {
    let mut found = interface_addresses();
    found.retain(|ip| {
        !ip.is_loopback()
            && !ip.is_unspecified()
            && match ip {
                IpAddr::V4(v4) => !v4.is_link_local(),
                IpAddr::V6(v6) => v6.segments()[0] & 0xffc0 != 0xfe80,
            }
    });
    found.sort_by_key(|ip| match network(ip) {
        "tailscale" => 0,
        "lan" => 1,
        _ => 2,
    });
    found.dedup();
    found
}

#[cfg(unix)]
#[allow(unsafe_code)]
fn interface_addresses() -> Vec<IpAddr> {
    let mut found = Vec::new();
    let mut list: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: getifaddrs fills `list`, which is freed below, and each entry
    // is read only while the list lives
    unsafe {
        if libc::getifaddrs(&mut list) != 0 {
            return found;
        }
        let mut entry = list;
        while !entry.is_null() {
            let address = (*entry).ifa_addr;
            if !address.is_null() {
                match i32::from((*address).sa_family) {
                    libc::AF_INET => {
                        let v4 = &*(address as *const libc::sockaddr_in);
                        found.push(IpAddr::from(u32::from_be(v4.sin_addr.s_addr).to_be_bytes()));
                    }
                    libc::AF_INET6 => {
                        let v6 = &*(address as *const libc::sockaddr_in6);
                        found.push(IpAddr::from(v6.sin6_addr.s6_addr));
                    }
                    _ => {}
                }
            }
            entry = (*entry).ifa_next;
        }
        libc::freeifaddrs(list);
    }
    found
}

/// The unicast addresses of the interfaces that are up, as
/// `GetAdaptersAddresses` lists them.
#[cfg(windows)]
#[allow(unsafe_code)]
fn interface_addresses() -> Vec<IpAddr> {
    use windows_sys::Win32::NetworkManagement::IpHelper::{
        GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST,
        GetAdaptersAddresses, IP_ADAPTER_ADDRESSES_LH,
    };
    use windows_sys::Win32::NetworkManagement::Ndis::IfOperStatusUp;
    use windows_sys::Win32::Networking::WinSock::{
        AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_IN, SOCKADDR_IN6,
    };
    const ERROR_BUFFER_OVERFLOW: u32 = 111;
    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    // 15 KB is enough on most machines; Windows says when it is not, and
    // how much it needs, which can grow before the next call
    let mut size: u32 = 15 * 1024;
    let mut buffer: Vec<u64> = Vec::new();
    for _ in 0..3 {
        buffer = vec![0u64; (size as usize).div_ceil(8)];
        // SAFETY: the buffer holds `size` bytes, aligned for the list.
        let result = unsafe {
            GetAdaptersAddresses(
                u32::from(AF_UNSPEC),
                flags,
                std::ptr::null(),
                buffer.as_mut_ptr().cast(),
                &mut size,
            )
        };
        match result {
            0 => break,
            ERROR_BUFFER_OVERFLOW => continue,
            _ => return Vec::new(),
        }
    }
    let mut found = Vec::new();
    let mut adapter = buffer.as_ptr().cast::<IP_ADAPTER_ADDRESSES_LH>();
    // SAFETY: Windows wrote a list of adapters into the buffer, each with
    // a list of addresses, which live as long as the buffer
    unsafe {
        while !adapter.is_null() {
            if (*adapter).OperStatus == IfOperStatusUp {
                let mut unicast = (*adapter).FirstUnicastAddress;
                while !unicast.is_null() {
                    let address = (*unicast).Address.lpSockaddr;
                    if !address.is_null() {
                        match (*address).sa_family {
                            AF_INET => {
                                let v4 = &*address.cast::<SOCKADDR_IN>();
                                let octets = v4.sin_addr.S_un.S_addr.to_ne_bytes();
                                found.push(IpAddr::from(octets));
                            }
                            AF_INET6 => {
                                let v6 = &*address.cast::<SOCKADDR_IN6>();
                                found.push(IpAddr::from(v6.sin6_addr.u.Byte));
                            }
                            _ => {}
                        }
                    }
                    unicast = (*unicast).Next;
                }
            }
            adapter = (*adapter).Next;
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The address a device reaches a Windows server at, for the direct
    /// link and the pairing code. The machine the tests run on has one.
    #[cfg(windows)]
    #[test]
    fn a_windows_machine_lists_the_addresses_of_its_interfaces() {
        let found = addresses();
        assert!(!found.is_empty());
        assert!(found.iter().all(|ip| !ip.is_loopback()), "{found:?}");
    }

    #[test]
    fn addresses_are_sorted_by_their_network() {
        let kinds: Vec<&str> = [
            "100.90.142.95",
            "100.128.0.1",
            "192.168.1.20",
            "10.0.0.2",
            "204.168.232.241",
            "fd7a:115c:a1e0::1",
            "fd00::5",
            "2a01:4f9::1",
        ]
        .iter()
        .map(|a| network(&a.parse().unwrap()))
        .collect();
        assert_eq!(
            kinds,
            [
                "tailscale",
                "other",
                "lan",
                "lan",
                "other",
                "tailscale",
                "lan",
                "other"
            ]
        );
        let found = addresses();
        assert!(found.iter().all(|ip| !ip.is_loopback()), "{found:?}");
    }
}
