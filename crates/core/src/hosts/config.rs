//! The hosts the person reaches with SSH: the `Host` entries of their SSH
//! config, which Settings › Hosts offers to add, and a destination they
//! type, as `ssh` takes it.

use std::path::{Path, PathBuf};

/// How deep `Include` is followed, as `ssh` stops.
const MAX_DEPTH: usize = 16;

/// A `Host` entry of the SSH config, by its first name, with what the
/// config sets for it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SshHost {
    pub alias: String,
    pub hostname: Option<String>,
    pub user: Option<String>,
    pub port: Option<u16>,
}

/// The named `Host` entries of `~/.ssh/config` under `home` and of the
/// files it includes, in the order `ssh` reads them. Patterns, negations
/// and `Match` blocks are left out, and so is a name an earlier entry
/// already has. A config that cannot be read has none.
pub fn hosts(home: &Path) -> Vec<SshHost> {
    let mut hosts = Vec::new();
    read_file(&home.join(".ssh/config"), home, 0, &mut hosts);
    hosts
}

fn read_file(file: &Path, home: &Path, depth: usize, hosts: &mut Vec<SshHost>) {
    let Ok(text) = std::fs::read_to_string(file) else {
        return;
    };
    // the entry the following settings belong to, if it is one listed
    let mut current: Option<usize> = None;
    for line in text.lines() {
        let Some((key, value)) = setting(line) else {
            continue;
        };
        match key.as_str() {
            "host" => {
                let names: Vec<String> = words(value)
                    .into_iter()
                    // patterns, and names ssh cannot be given whole
                    .filter(|name| {
                        !name.contains(['*', '?', '!']) && !name.contains(char::is_whitespace)
                    })
                    .collect();
                current = names.first().and_then(|first| {
                    if hosts.iter().any(|h| &h.alias == first) {
                        return None;
                    }
                    hosts.push(SshHost {
                        alias: first.clone(),
                        hostname: None,
                        user: None,
                        port: None,
                    });
                    Some(hosts.len() - 1)
                });
            }
            "match" => current = None,
            "include" if depth < MAX_DEPTH => {
                for pattern in words(value) {
                    for included in include_files(&pattern, home) {
                        read_file(&included, home, depth + 1, hosts);
                    }
                }
            }
            // the first value given is the one `ssh` uses
            "hostname" | "user" | "port" => {
                let Some(host) = current.map(|i| &mut hosts[i]) else {
                    continue;
                };
                let value = words(value).into_iter().next();
                match key.as_str() {
                    "hostname" if host.hostname.is_none() => host.hostname = value,
                    "user" if host.user.is_none() => host.user = value,
                    "port" if host.port.is_none() => {
                        host.port = value.and_then(|v| v.parse().ok());
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
}

/// A line's keyword, in lower case, and its value: `Key value` or
/// `Key=value`. Blank lines and comments have none.
fn setting(line: &str) -> Option<(String, &str)> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
        return None;
    }
    let end = line.find(|c: char| c.is_whitespace() || c == '=')?;
    let key = line[..end].to_ascii_lowercase();
    let rest = line[end..].trim_start();
    let rest = rest.strip_prefix('=').unwrap_or(rest).trim();
    Some((key, rest))
}

/// The words of a value, a quoted one kept whole.
fn words(value: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut rest = value.trim();
    while !rest.is_empty() {
        if let Some(quoted) = rest.strip_prefix('"') {
            let end = quoted.find('"').unwrap_or(quoted.len());
            words.push(quoted[..end].to_string());
            rest = quoted.get(end + 1..).unwrap_or("").trim_start();
        } else {
            let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
            words.push(rest[..end].to_string());
            rest = rest[end..].trim_start();
        }
    }
    words
}

/// The files an `Include` names, as `ssh` finds them: `~` is the home
/// folder, a relative path is under `~/.ssh`, and a pattern matches files,
/// in sorted order.
fn include_files(pattern: &str, home: &Path) -> Vec<PathBuf> {
    let path = if let Some(rest) = pattern.strip_prefix("~/") {
        home.join(rest)
    } else if Path::new(pattern).is_absolute() {
        PathBuf::from(pattern)
    } else {
        home.join(".ssh").join(pattern)
    };
    let mut found = vec![PathBuf::new()];
    for part in path.components() {
        let part = part.as_os_str().to_string_lossy().into_owned();
        if !part.contains(['*', '?', '[']) {
            for path in &mut found {
                path.push(&part);
            }
            continue;
        }
        let mut next = Vec::new();
        for dir in &found {
            let Ok(entries) = std::fs::read_dir(dir) else {
                continue;
            };
            let mut names: Vec<String> = entries
                .filter_map(|e| e.ok())
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|name| !name.starts_with('.') && matches(&part, name))
                .collect();
            names.sort();
            next.extend(names.into_iter().map(|name| dir.join(name)));
        }
        found = next;
    }
    found.into_iter().filter(|p| p.is_file()).collect()
}

/// Whether `name` matches the glob `pattern`, with `*`, `?` and `[…]`.
fn matches(pattern: &str, name: &str) -> bool {
    fn at(p: &[char], n: &[char]) -> bool {
        match p.first() {
            None => n.is_empty(),
            Some('*') => (0..=n.len()).any(|i| at(&p[1..], &n[i..])),
            Some('?') => !n.is_empty() && at(&p[1..], &n[1..]),
            Some('[') => {
                let Some(end) = p.iter().position(|&c| c == ']') else {
                    return n.first() == Some(&'[') && at(&p[1..], &n[1..]);
                };
                let Some(&c) = n.first() else {
                    return false;
                };
                let set = &p[1..end];
                let (negated, set) = match set.first() {
                    Some('!' | '^') => (true, &set[1..]),
                    _ => (false, set),
                };
                let mut hit = false;
                let mut i = 0;
                while i < set.len() {
                    if i + 2 < set.len() && set[i + 1] == '-' {
                        hit |= set[i] <= c && c <= set[i + 2];
                        i += 3;
                    } else {
                        hit |= set[i] == c;
                        i += 1;
                    }
                }
                hit != negated && at(&p[end + 1..], &n[1..])
            }
            Some(&c) => n.first() == Some(&c) && at(&p[1..], &n[1..]),
        }
    }
    let p: Vec<char> = pattern.chars().collect();
    let n: Vec<char> = name.chars().collect();
    at(&p, &n)
}

/// A destination the person typed, as `ssh` takes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Destination {
    /// What Pinrail passes to `ssh`: `[user@]host`, or
    /// `ssh://[user@]host:port` with a port.
    pub target: String,
    /// The name the host gets unless the person gives one.
    pub name: String,
}

/// Reads `user@host`, `user@host:2222`, `ssh://user@host:2222` or a
/// `Host` alias. A destination that `ssh` could read as an option, that
/// holds spaces or control characters, or whose user name holds other
/// characters than letters, digits, `.`, `_`, `-` and `+`, is refused.
pub fn destination(text: &str) -> Result<Destination, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("Type a destination, such as p@box.".into());
    }
    if text.starts_with('-') || text.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("{text} is not a destination ssh takes."));
    }
    let rest = text.strip_prefix("ssh://").unwrap_or(text);
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    let (user, hostport) = match rest.rsplit_once('@') {
        Some((user, hostport)) => (Some(user), hostport),
        None => (None, rest),
    };
    // a user name that ssh may pass to a shell, as %r in a ProxyCommand,
    // holds no character the shell reads
    let valid_user = |u: &str| {
        !u.is_empty()
            && !u.starts_with('-')
            && u.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
    };
    if user.is_some_and(|u| !valid_user(u)) {
        return Err(format!("{text} is not a destination ssh takes."));
    }
    let (host, port) =
        split_port(hostport).ok_or_else(|| format!("{text} is not a destination ssh takes."))?;
    let valid_host = |h: &str| {
        !h.is_empty()
            && h.chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':' | '%'))
    };
    if !valid_host(host) || host.starts_with('-') {
        return Err(format!("{text} is not a destination ssh takes."));
    }
    let bracketed = if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    let user_part = user.map(|u| format!("{u}@")).unwrap_or_default();
    let target = match port {
        Some(port) => format!("ssh://{user_part}{bracketed}:{port}"),
        None => format!("{user_part}{host}"),
    };
    Ok(Destination {
        target,
        name: default_name(host),
    })
}

/// The host and the port of `host[:port]` or `[ipv6]:port`; an address
/// with several colons and no brackets is an IPv6 address without a port.
fn split_port(hostport: &str) -> Option<(&str, Option<u16>)> {
    if let Some(inner) = hostport.strip_prefix('[') {
        let (host, after) = inner.split_once(']')?;
        return match after {
            "" => Some((host, None)),
            _ => Some((host, Some(after.strip_prefix(':')?.parse().ok()?))),
        };
    }
    match hostport.split_once(':') {
        Some((host, port)) if !port.contains(':') => Some((host, Some(port.parse().ok()?))),
        _ => Some((hostport, None)),
    }
}

/// A host's name from its address: an IP address whole, otherwise its first
/// label, such as `box` for `box.example.com`.
pub fn default_name(host: &str) -> String {
    if host.parse::<std::net::IpAddr>().is_ok() {
        return host.to_string();
    }
    host.split('.').next().unwrap_or(host).to_string()
}

/// The name a server gets from its machine's `hostname`: its first label,
/// or none when it does not tell the server apart, as with `localhost`.
pub fn machine_name(hostname: &str) -> Option<String> {
    let hostname = hostname.trim();
    let name = default_name(hostname);
    let told_apart = !name.is_empty()
        && !name.eq_ignore_ascii_case("localhost")
        && hostname.parse::<std::net::IpAddr>().is_err();
    told_apart.then_some(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn the_config_lists_its_named_hosts_with_what_it_sets_for_them() {
        let home = tempfile::tempdir().unwrap();
        write(
            &home.path().join(".ssh/config"),
            "# work\nHost box box-alias\n  HostName 10.0.0.7\n  User root\n  Port 2222\n  User other\n\
             Host *.internal !secret\n  User p\nHost=lab\n  hostname = lab.example.com\nMatch host x\n  User y\nHost \"quoted name\"\n  User q\n",
        );
        assert_eq!(
            hosts(home.path()),
            vec![
                SshHost {
                    alias: "box".into(),
                    hostname: Some("10.0.0.7".into()),
                    user: Some("root".into()),
                    port: Some(2222),
                },
                SshHost {
                    alias: "lab".into(),
                    hostname: Some("lab.example.com".into()),
                    user: None,
                    port: None,
                },
            ]
        );
    }

    #[test]
    fn included_files_are_read_in_place_and_in_sorted_order() {
        let home = tempfile::tempdir().unwrap();
        write(
            &home.path().join(".ssh/config"),
            "Include config.d/*\nHost last\nInclude ~/other.conf\n",
        );
        write(&home.path().join(".ssh/config.d/b-lab"), "Host lab\n");
        write(
            &home.path().join(".ssh/config.d/a-work"),
            "Host work\n  HostName 10.0.0.1\n",
        );
        write(&home.path().join(".ssh/config.d/.hidden"), "Host hidden\n");
        write(
            &home.path().join("other.conf"),
            "Host other\nHost work\n  HostName ignored\n",
        );
        let aliases: Vec<String> = hosts(home.path()).into_iter().map(|h| h.alias).collect();
        assert_eq!(aliases, ["work", "lab", "last", "other"]);
        assert_eq!(hosts(home.path())[0].hostname.as_deref(), Some("10.0.0.1"));
    }

    #[test]
    fn an_include_that_names_itself_stops() {
        let home = tempfile::tempdir().unwrap();
        write(&home.path().join(".ssh/config"), "Host a\nInclude config\n");
        assert_eq!(hosts(home.path()).len(), 1);
    }

    #[test]
    fn a_missing_config_has_no_hosts() {
        let home = tempfile::tempdir().unwrap();
        assert!(hosts(home.path()).is_empty());
    }

    #[test]
    fn a_typed_destination_becomes_what_ssh_takes() {
        for (typed, target, name) in [
            ("box", "box", "box"),
            ("p@box.example.com", "p@box.example.com", "box"),
            (
                "root@204.168.232.241",
                "root@204.168.232.241",
                "204.168.232.241",
            ),
            (
                "deploy@10.0.0.7:2222",
                "ssh://deploy@10.0.0.7:2222",
                "10.0.0.7",
            ),
            ("ssh://p@box:22/", "ssh://p@box:22", "box"),
            ("p@[::1]:2222", "ssh://p@[::1]:2222", "::1"),
            ("p@fe80::1", "p@fe80::1", "fe80::1"),
        ] {
            assert_eq!(
                destination(typed),
                Ok(Destination {
                    target: target.into(),
                    name: name.into(),
                }),
                "{typed}"
            );
        }
    }

    #[test]
    fn a_destination_ssh_could_read_as_an_option_is_refused() {
        for typed in [
            "",
            "-oProxyCommand=sh",
            "p@-oProxyCommand=sh",
            "p@box name",
            "p@bo\nx",
            "@box",
            "p@box:port",
            "p@box;rm",
        ] {
            assert!(destination(typed).is_err(), "{typed:?}");
        }
    }

    #[test]
    fn a_user_name_with_shell_characters_is_refused() {
        for typed in [
            "$(id)@box",
            "p;id@box",
            "`id`@box",
            "p|id@box",
            "p'x@box",
            "-p@box",
            "p%r@box",
        ] {
            assert!(destination(typed).is_err(), "{typed:?}");
        }
        for typed in ["p.n@box", "p_n@box", "p-n@box", "p+ci@box", "P9@box"] {
            assert!(destination(typed).is_ok(), "{typed:?}");
        }
    }

    #[test]
    fn globs_match_as_ssh_matches_them() {
        assert!(matches("*", "work"));
        assert!(matches("a-*", "a-work"));
        assert!(!matches("a-*", "b-work"));
        assert!(matches("[ab]-?", "b-1"));
        assert!(!matches("[!ab]-?", "b-1"));
        assert!(matches("[a-c]x", "bx"));
    }
}
