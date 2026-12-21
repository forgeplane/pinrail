//! Ports for a test's host to listen on, which no other test takes.
//!
//! A port the system hands out for port 0 is one it also hands out for
//! outgoing connections, and nothing holds it once the test reads it: a
//! test in another process can take it before the host listens. The ports
//! here come from below the system's ephemeral range, and each is held for
//! the test process by a lock file, which the system releases when the
//! process ends. The core's tests use this file too.

use std::collections::hash_map::RandomState;
use std::fs::File;
use std::hash::{BuildHasher, Hasher};
use std::sync::Mutex;

/// Below the ephemeral ports of macOS and Windows (from 49152) and of
/// Linux (from 32768).
pub const PORTS: std::ops::Range<u16> = 20_000..32_000;

/// The lock files of the ports this process holds.
static HELD: Mutex<Vec<File>> = Mutex::new(Vec::new());

/// A port on 127.0.0.1 that is free now, and that no other test of this
/// run is given while this test process runs.
pub fn free_port() -> u16 {
    let dir = std::env::temp_dir().join("pinrail-test-ports");
    std::fs::create_dir_all(&dir).unwrap();
    let span = u64::from(PORTS.end - PORTS.start);
    loop {
        let offset = RandomState::new().build_hasher().finish() % span;
        let port = PORTS.start + u16::try_from(offset).unwrap();
        let Ok(lock) = File::create(dir.join(port.to_string())) else {
            continue;
        };
        if lock.try_lock().is_err() {
            continue;
        }
        // a program outside the tests may listen on it
        if std::net::TcpListener::bind(("127.0.0.1", port)).is_err() {
            continue;
        }
        HELD.lock().unwrap_or_else(|e| e.into_inner()).push(lock);
        return port;
    }
}

#[test]
fn a_port_is_given_once_and_outside_the_ephemeral_range() {
    let ports: Vec<u16> = (0..50).map(|_| free_port()).collect();
    let mut unique = ports.clone();
    unique.sort_unstable();
    unique.dedup();
    assert_eq!(unique.len(), ports.len(), "{ports:?}");
    assert!(ports.iter().all(|p| PORTS.contains(p)), "{ports:?}");
}
