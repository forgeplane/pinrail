//! The settings of a host's direct connection: the addresses and the port
//! it listens on for devices paired with it.

use std::net::IpAddr;

use serde_json::{Value, json};

/// The port the host listens on unless the person chooses another.
pub const DEFAULT_PORT: u16 = 47620;

/// What the host listens on, as `host/direct.json` keeps it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    pub addresses: Vec<IpAddr>,
    pub port: u16,
}

impl Settings {
    /// The settings in a `host.direct` call or `direct.json`. Each address
    /// is a specific one, not `0.0.0.0` or `::`, and is listed once.
    pub fn from_json(value: &Value) -> Result<Self, String> {
        let addresses = value["addresses"]
            .as_array()
            .ok_or("addresses must be a list")?
            .iter()
            .map(|a| {
                let ip: IpAddr = a
                    .as_str()
                    .and_then(|a| a.parse().ok())
                    .ok_or_else(|| format!("{a} is not an IP address"))?;
                if ip.is_unspecified() {
                    return Err(format!("{ip} would listen on every address"));
                }
                Ok(ip)
            })
            .collect::<Result<Vec<_>, String>>()?;
        if let Some(ip) = addresses
            .iter()
            .enumerate()
            .find_map(|(i, ip)| addresses[..i].contains(ip).then_some(ip))
        {
            return Err(format!("{ip} is listed twice"));
        }
        let port = match &value["port"] {
            Value::Null => DEFAULT_PORT,
            port => port
                .as_u64()
                .and_then(|p| u16::try_from(p).ok())
                .filter(|p| *p >= 1024)
                .ok_or("port must be a number from 1024 to 65535")?,
        };
        Ok(Self { addresses, port })
    }

    pub fn to_json(&self) -> Value {
        json!({"addresses": self.addresses, "port": self.port})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_list_each_address_once() {
        let twice = json!({"addresses": ["100.90.1.2", "10.0.0.2", "100.90.1.2"]});
        assert_eq!(
            Settings::from_json(&twice),
            Err("100.90.1.2 is listed twice".to_string())
        );
    }

    #[test]
    fn settings_never_listen_on_every_address() {
        let ok = Settings::from_json(&json!({"addresses": ["100.90.142.95", "fd7a::1"]})).unwrap();
        assert_eq!(ok.port, DEFAULT_PORT);
        assert_eq!(Settings::from_json(&ok.to_json()).unwrap(), ok);
        for bad in [
            json!({"addresses": ["0.0.0.0"]}),
            json!({"addresses": ["::"]}),
            json!({"addresses": ["box.tail1234.ts.net"]}),
            json!({"addresses": ["127.0.0.1"], "port": 80}),
            json!({}),
        ] {
            assert!(Settings::from_json(&bad).is_err(), "{bad}");
        }
    }
}
