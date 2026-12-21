//! The text of the keys and of the link a device pairs with a host by.

use std::time::Duration;

use pinrail_channel::PublicKey;

/// How long the person at the host has to answer once a device has
/// presented the code.
pub const ANSWER_WITHIN: Duration = Duration::from_secs(2 * 60);

/// A key as files and the command line write it: 64 hexadecimal digits.
pub fn key_text(key: &[u8; 32]) -> String {
    key.iter().map(|b| format!("{b:02x}")).collect()
}

/// The key `text` writes, if it is one.
pub fn parse_key(text: &str) -> Option<[u8; 32]> {
    if text.len() != 64 || !text.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut key = [0; 32];
    for (byte, at) in key.iter_mut().zip((0..).step_by(2)) {
        *byte = u8::from_str_radix(&text[at..at + 2], 16).ok()?;
    }
    Some(key)
}

/// What a device needs to pair with a host by code: where the host
/// listens, its key, and the code's one-time secret. The host prints it as
/// `pinrail://pair?address=…&port=…&host=…&secret=…`, with the key and the
/// secret in unpadded URL-safe base64.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    pub address: std::net::SocketAddr,
    pub host: PublicKey,
    pub secret: pinrail_channel::PairingSecret,
}

const LINK_START: &str = "pinrail://pair?";

impl std::fmt::Display for Link {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        write!(
            f,
            "{LINK_START}address={}&port={}&host={}&secret={}",
            self.address.ip(),
            self.address.port(),
            b64.encode(self.host),
            b64.encode(self.secret)
        )
    }
}

impl std::str::FromStr for Link {
    type Err = String;

    /// Reads a link that [`Link`]'s `Display` wrote, with spaces around it
    /// and the fields in any order.
    fn from_str(text: &str) -> Result<Self, String> {
        use base64::Engine;
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let invalid = || "this is not a Pinrail pairing link".to_string();
        let query = text.trim().strip_prefix(LINK_START).ok_or_else(invalid)?;
        let (mut ip, mut port, mut host, mut secret) = (None, None, None, None);
        for field in query.split('&') {
            let (name, value) = field.split_once('=').ok_or_else(invalid)?;
            let key = || -> Option<[u8; 32]> { b64.decode(value).ok()?.try_into().ok() };
            match name {
                "address" => ip = value.parse::<std::net::IpAddr>().ok(),
                "port" => port = value.parse::<u16>().ok(),
                "host" => host = key(),
                "secret" => secret = key(),
                _ => {}
            }
        }
        match (ip, port, host, secret) {
            (Some(ip), Some(port), Some(host), Some(secret)) => Ok(Link {
                address: std::net::SocketAddr::new(ip, port),
                host,
                secret,
            }),
            _ => Err("the pairing link is incomplete: copy all of it".to_string()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pairing_link_reads_back_as_it_was_written() {
        for address in ["100.90.142.95:47620", "[fd7a:115c:a1e0::1]:50000"] {
            let link = Link {
                address: address.parse().unwrap(),
                host: [171; 32],
                secret: [7; 32],
            };
            let text = link.to_string();
            assert!(text.starts_with("pinrail://pair?address="), "{text}");
            assert_eq!(format!("  {text}\n").parse::<Link>(), Ok(link));
        }
        assert!("https://pinrail.dev".parse::<Link>().is_err());
        let cut = "pinrail://pair?address=10.0.0.2&port=47620&host=q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s";
        assert!(cut.parse::<Link>().unwrap_err().contains("incomplete"));
    }

    #[test]
    fn only_64_hexadecimal_digits_are_a_key() {
        assert_eq!(parse_key(&key_text(&[171; 32])), Some([171; 32]));
        for text in ["", "ab", &"g".repeat(64), &"é".repeat(32)] {
            assert_eq!(parse_key(text), None, "{text}");
        }
    }
}
