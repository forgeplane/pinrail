//! The terminal host: a process that runs agents in terminals and outlives
//! the app. The core finds it through its registration, connects to its
//! socket and speaks the framed protocol of [`frame`] with it.
//!
//! Agents run in PTYs on Unix and on pseudo consoles (ConPTY) on Windows.

pub mod agents;
mod budget;
pub mod client;
pub mod code_pairing;
pub mod compress;
pub mod direct;
pub mod environment;
pub mod events;
#[cfg(unix)]
pub mod fdpass;
#[cfg(windows)]
#[path = "fdpass_windows.rs"]
pub mod fdpass;
pub mod filter;
pub mod folders;
pub mod forward;
pub mod frame;
#[cfg(feature = "server")]
pub mod holder;
#[cfg(feature = "server")]
pub mod holders;
pub mod interfaces;
pub mod launch;
pub mod leader;
pub mod link;
pub mod log;
pub mod net;
pub mod network;
pub mod outbox;
pub mod pairing;
pub mod paths;
pub mod probe;
pub mod programs;
pub mod protocol;
#[cfg(unix)]
pub mod pty;
#[cfg(windows)]
#[path = "pty_windows.rs"]
pub mod pty;
mod pty_common;
pub mod records;
pub mod registration;
pub mod ring;
#[cfg(feature = "server")]
pub mod server;
pub mod service;
#[cfg(unix)]
mod sys;
/// The effective user id of this process.
#[cfg(unix)]
pub use sys::uid;
#[cfg(windows)]
#[path = "sys_windows.rs"]
mod sys;
#[cfg(feature = "server")]
pub mod terminal;
pub mod uploads;
pub mod usage;
pub mod viewers;
#[cfg(windows)]
mod win;

/// The protocol generation: the framing, `hello`, `host.info`,
/// `terminal.list` and `host.stop`, which never change within one.
pub const GENERATION: u32 = 1;

/// The reason in the `CLOSE` a host sends to a controller whose place
/// another computer's link took.
pub const TAKEN_OVER: &str = "taken over";

/// The reason in the `CLOSE` a host sends to a direct connection whose
/// device is no longer paired.
pub const UNPAIRED: &str = "unpaired";

/// "pinrail-host/<version>"
pub fn name() -> String {
    format!("pinrail-host/{}", env!("CARGO_PKG_VERSION"))
}

/// The current time, as the protocol and the registration write it.
pub fn now() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Micros, true)
}

/// `bytes` random bytes, hex-encoded.
pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("the operating system's random numbers");
    buf.iter().map(|b| format!("{b:02x}")).collect()
}

/// Writes `bytes` to `path`, readable by its owner only, through a
/// temporary file renamed into place, so that a reader never sees half of
/// it.
pub(crate) fn write_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    let temporary = written_aside(path, bytes)?;
    std::fs::rename(&temporary, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&temporary);
    })
}

/// Writes `bytes` to `path` as [`write_private`] does, unless `path`
/// exists: then leaves it as it is, and gives `false`.
pub(crate) fn create_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<bool> {
    let temporary = written_aside(path, bytes)?;
    // a link fails on a file that exists, where a rename replaces it
    let linked = std::fs::hard_link(&temporary, path);
    let _ = std::fs::remove_file(&temporary);
    match linked {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => Ok(false),
        Err(error) => Err(error),
    }
}

/// A new temporary file beside `path` that holds `bytes`, readable by its
/// owner only.
fn written_aside(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<std::path::PathBuf> {
    use std::io::Write;
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(".{}.{}.tmp", std::process::id(), random_hex(8)));
    let temporary = path.with_file_name(name);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    let mut file = private(&mut options).open(&temporary)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    if let Err(error) = written {
        let _ = std::fs::remove_file(&temporary);
        return Err(error);
    }
    Ok(temporary)
}

pub use sys::boot_id;

/// Makes the folder `dir` its owner's alone on Windows: a protected ACL of
/// this user and the system, which what is made in it inherits, as mode
/// 0700 is on Unix, where the caller sets that.
#[cfg(windows)]
pub fn make_private(dir: &std::path::Path) -> std::io::Result<()> {
    win::make_private(dir)
}

/// On Windows, keeps this process's standard streams from the processes
/// it starts; Unix closes them on exec already.
pub fn keep_own_output_from_children() {
    #[cfg(windows)]
    sys::keep_own_output_from_children();
}

/// `options` with the file readable by its owner only, as the host keeps
/// its registration, records and log.
pub(crate) fn private(options: &mut std::fs::OpenOptions) -> &mut std::fs::OpenOptions {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
}
