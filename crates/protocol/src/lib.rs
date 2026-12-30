//! What Pinrail and its terminal host say to each other: the framing of
//! [`frame`], the methods and errors of [`protocol`], the compression of a
//! link, and the text of a pairing.

pub mod compress;
pub mod direct;
pub mod frame;
pub mod pairing;
pub mod protocol;

/// The protocol generation: the framing, `hello`, `host.info`,
/// `terminal.list` and `host.stop`, which never change within one.
pub const GENERATION: u32 = 1;

/// The reason in the `CLOSE` a host sends to a controller whose place
/// another computer's link took.
pub const TAKEN_OVER: &str = "taken over";

/// The error code of a `hello` that another computer's link would take
/// the host from, while that link is connected and the hello does not
/// ask to take it over.
pub const IN_USE: &str = "in_use";

/// The reason in the `CLOSE` a host sends to a direct connection whose
/// device is no longer paired.
pub const UNPAIRED: &str = "unpaired";

/// The forwarder that the `pinrail` command on a server reaches.
pub mod forward {
    /// The most a forwarded body may be: it crosses the link in one frame.
    pub const MAX_BODY: usize = 2 * 1024 * 1024 + 512 * 1024;
}
