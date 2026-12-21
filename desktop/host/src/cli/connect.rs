//! `pinrail-host connect`.

use std::path::Path;
use std::process::ExitCode;

use pinrail_host::frame::{self, Frame};
use pinrail_host::paths::Paths;
use pinrail_host::registration::Registration;
use serde_json::json;

#[derive(clap::Args)]
pub struct Args {
    /// Start a host from this binary first when none of its build runs, as
    /// the app does on its own computer
    #[arg(long)]
    start: bool,
}

/// Bridges standard input and output to the running host's socket, for
/// a core that reaches this computer over SSH. The first message, its
/// `hello`, gets the host's secret, so being able to run this command
/// as the person is what lets a remote core in.
pub fn run(data_dir: &Path, args: Args) -> ExitCode {
    if args.start
        && let Err(error) = super::start_host(data_dir, false)
    {
        return super::fail(&error);
    }
    let Some(registration) =
        Registration::read(&Paths::new(data_dir).registration()).filter(Registration::may_be_live)
    else {
        return super::fail("no host is running");
    };
    let socket = match pinrail_host::net::connect(&registration.socket) {
        Ok(socket) => socket,
        Err(error) => return super::fail(&error.to_string()),
    };
    // what a login shell printed before this program ran comes before
    // this line, which the core reads up to
    {
        use std::io::Write;
        let mut stdout = std::io::stdout().lock();
        if stdout
            .write_all(pinrail_host::link::LINK_MARKER)
            .and_then(|()| stdout.flush())
            .is_err()
        {
            return super::fail("the output closed");
        }
    }
    let mut stdin = std::io::stdin().lock();
    let first = match frame::read_blocking(&mut stdin) {
        Ok(Some(first)) => first,
        _ => return super::fail("the first message must be a hello"),
    };
    let Ok(mut hello) = serde_json::from_slice::<serde_json::Value>(&first.payload) else {
        return super::fail("the first message must be a hello");
    };
    hello["params"]["secret"] = json!(registration.secret);
    let mut writer = match socket.try_clone() {
        Ok(writer) => writer,
        Err(error) => return super::fail(&error.to_string()),
    };
    if frame::write_blocking(&mut writer, &Frame::json(&hello)).is_err() {
        return super::fail("the host closed the connection");
    }
    let mut reader = socket;
    // flushed after each read: stdout is line-buffered, and frames are
    // binary
    let output = std::thread::spawn(move || {
        use std::io::{Read, Write};
        let mut stdout = std::io::stdout().lock();
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if stdout
                        .write_all(&buf[..n])
                        .and_then(|()| stdout.flush())
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
    });
    let _ = std::io::copy(&mut stdin, &mut writer);
    // the end of the input, for the host to read: a socket closes its
    // writing; a pipe cannot close one way, so on Windows the bridge
    // lets go of all of it, as the side that wrote is gone
    let how = if cfg!(windows) {
        std::net::Shutdown::Both
    } else {
        std::net::Shutdown::Write
    };
    let _ = writer.shutdown(how);
    let _ = output.join();
    ExitCode::SUCCESS
}
