//! The system calls of the host process alone, beside those it shares
//! with its clients in [`pinrail_host_client::sys`].

pub use pinrail_host_client::sys::*;

/// Windows has no limit of open handles to raise: the host keeps as many
/// terminals as the limit for a thousand descriptors allows elsewhere.
pub fn raise_open_files(_most: u64) -> u64 {
    8_192
}
