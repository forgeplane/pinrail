//! The output of a short command, read once the command has exited.

use std::io;
use std::process::{Command, Output};

/// Runs a command that prints a few lines, and returns its output once it
/// has exited. [`Command::output`] waits until the output closes, which a
/// program that inherited it keeps from happening for as long as it runs.
/// macOS cannot make a pipe that is private from the start, so any program
/// that another thread starts at that moment can inherit it, such as a host
/// that outlives the app.
///
/// A command that prints more than a pipe holds, 16 KiB or more, would wait
/// forever for its output to be read.
#[cfg(unix)]
pub fn output_once_exited(command: &mut Command) -> io::Result<Output> {
    use std::process::Stdio;
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    let status = child.wait()?;
    let (stdout, stderr) = (child.stdout.take(), child.stderr.take());
    Ok(Output {
        status,
        stdout: stdout.map(what_is_there).transpose()?.unwrap_or_default(),
        stderr: stderr.map(what_is_there).transpose()?.unwrap_or_default(),
    })
}

/// What a pipe holds now, without waiting for more.
#[cfg(unix)]
fn what_is_there(mut pipe: impl io::Read + std::os::fd::AsFd) -> io::Result<Vec<u8>> {
    crate::sys::set_nonblocking(pipe.as_fd())?;
    let mut bytes = Vec::new();
    match pipe.read_to_end(&mut bytes) {
        Err(error) if error.kind() != io::ErrorKind::WouldBlock => Err(error),
        // read_to_end keeps what it read before the error
        _ => Ok(bytes),
    }
}

/// None of the commands this is for runs on Windows.
#[cfg(windows)]
pub fn output_once_exited(command: &mut Command) -> io::Result<Output> {
    command.output()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn a_program_that_keeps_the_output_open_is_not_waited_for() {
        let started = std::time::Instant::now();
        // the sleep inherits the output and outlives the command
        let script = "echo name; echo problem >&2; sleep 20 & exit 3";
        let output = output_once_exited(Command::new("sh").args(["-c", script])).unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(10));
        assert_eq!(output.stdout, b"name\n");
        assert_eq!(output.stderr, b"problem\n");
        assert_eq!(output.status.code(), Some(3));
    }
}
