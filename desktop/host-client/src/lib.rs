//! The side of Pinrail that reaches a terminal host: finding or starting
//! it, connecting to it over a socket, SSH or a direct connection, and the
//! files and folders the host and its clients share. The host program uses
//! the same files and folders, through [`paths`] and [`registration`].

pub mod client;
pub mod environment;
#[cfg(unix)]
pub mod fdpass;
#[cfg(windows)]
#[path = "fdpass_windows.rs"]
pub mod fdpass;
pub mod interfaces;
pub mod launch;
pub mod link;
pub mod log;
pub mod net;
pub mod network;
pub mod output;
pub mod pairing;
pub mod paths;
pub mod registration;
#[cfg(unix)]
#[doc(hidden)]
pub mod sys;
/// The effective user id of this process.
#[cfg(unix)]
pub use sys::uid;
#[cfg(windows)]
#[path = "sys_windows.rs"]
#[doc(hidden)]
pub mod sys;
pub mod uploads;
#[cfg(windows)]
#[doc(hidden)]
pub mod win;

pub use pinrail_protocol::{GENERATION, IN_USE, TAKEN_OVER, UNPAIRED, compress, frame, protocol};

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
#[doc(hidden)]
pub fn write_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<()> {
    let temporary = written_aside(path, bytes)?;
    std::fs::rename(&temporary, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&temporary);
    })
}

/// Writes `bytes` to `path` as [`write_private`] does, unless `path`
/// exists: then leaves it as it is, and gives `false`.
#[doc(hidden)]
pub fn create_private(path: &std::path::Path, bytes: &[u8]) -> std::io::Result<bool> {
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

/// On Windows, stops the handles this process inherited from being
/// inherited by the processes it starts. Call it first thing in `main`.
pub fn stop_passing_on_inherited_handles() {
    #[cfg(windows)]
    sys::stop_passing_on_inherited_handles();
}

/// `options` with the file readable by its owner only, as the host keeps
/// its registration, records and log.
#[doc(hidden)]
pub fn private(options: &mut std::fs::OpenOptions) -> &mut std::fs::OpenOptions {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
}
