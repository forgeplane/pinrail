//! The terminal host: a process that runs agents in terminals and outlives
//! the app. The core finds it through its registration, connects to its
//! socket and speaks the framed protocol of [`frame`] with it.
//!
//! Agents run in PTYs on Unix and on pseudo consoles (ConPTY) on Windows.

#[cfg(windows)]
pub use pinrail_host_client::make_private;
#[cfg(unix)]
mod sys;
#[cfg(windows)]
#[path = "sys_windows.rs"]
mod sys;
#[cfg(unix)]
pub use pinrail_host_client::uid;
#[cfg(windows)]
pub(crate) use pinrail_host_client::win;
pub use pinrail_host_client::{
    boot_id, client, create_private, environment, fdpass, interfaces,
    keep_own_output_from_children, launch, link, log, name, net, network, now, pairing, paths,
    private, random_hex, registration, stop_passing_on_inherited_handles, write_private,
};
pub use pinrail_protocol::{GENERATION, IN_USE, TAKEN_OVER, UNPAIRED, compress, frame, protocol};

pub mod agents;
mod budget;
mod chats;
pub mod code_pairing;
pub mod direct;
pub mod events;
pub mod filter;
pub mod firewall;
pub mod folders;
pub mod forward;
pub mod holder;
pub mod holders;
pub mod leader;
pub mod outbox;
pub mod probe;
pub mod programs;
#[cfg(unix)]
pub mod pty;
#[cfg(windows)]
#[path = "pty_windows.rs"]
pub mod pty;
mod pty_common;
pub mod records;
pub mod ring;
pub mod server;
pub mod service;
pub mod terminal;
pub mod uploads;
pub mod usage;
pub mod viewers;
