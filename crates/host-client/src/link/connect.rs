//! The ways a link reaches its host: the host of this computer, a command
//! such as `ssh`, or a direct connection through the encrypted channel.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::{Connector, Route};
use crate::registration::Registration;

/// How long a command may take to reach its host and print [`LINK_MARKER`]:
/// long enough for a host to start on a busy server.
const COMMAND_WITHIN: Duration = Duration::from_secs(40);
/// The line `pinrail-host connect` prints before its frames, which the link
/// reads up to, past whatever a login shell printed first.
pub const LINK_MARKER: &[u8] = b"PINRAIL-LINK/1\n";
/// How long a direct address may take to connect and to finish its
/// handshake.
const DIRECT_WITHIN: Duration = Duration::from_secs(5);

/// A connection to the host, before its hello.
pub(super) struct Established {
    pub(super) reader: Box<dyn tokio::io::AsyncRead + Unpin + Send>,
    pub(super) writer: Box<dyn tokio::io::AsyncWrite + Unpin + Send>,
    pub(super) secret: String,
    pub(super) route: Route,
    /// Which of [`Connector::Routes`] it is, for a link with several.
    pub(super) index: Option<usize>,
    /// The program that carries the connection, which ends with it.
    pub(super) _child: Option<tokio::process::Child>,
}

/// Why a connector did not reach its host.
#[derive(Debug)]
pub(super) struct Unreached {
    pub(super) reason: String,
    /// A host closed the handshake of a direct connection, as one does for
    /// a device it does not list as paired.
    pub(super) refused: bool,
}

impl From<String> for Unreached {
    fn from(reason: String) -> Self {
        Unreached {
            reason,
            refused: false,
        }
    }
}

impl Unreached {
    /// The failures of several tries in one: refused when any was.
    pub(super) fn all(failures: Vec<Unreached>) -> Unreached {
        Unreached {
            refused: failures.iter().any(|f| f.refused),
            reason: failures
                .into_iter()
                .map(|f| f.reason)
                .collect::<Vec<_>>()
                .join("; "),
        }
    }
}

/// Connects by one connector, without saying hello.
pub(super) fn establish(
    connector: &Connector,
) -> std::pin::Pin<Box<dyn Future<Output = Result<Established, Unreached>> + Send + '_>> {
    Box::pin(async move {
        let (socket, secret) = match connector {
            Connector::Routes(routes) => {
                // only a link's own connector races; one inside it is tried in turn
                let mut failures = Vec::new();
                for route in routes {
                    match establish(route).await {
                        Ok(established) => return Ok(established),
                        Err(unreached) => failures.push(unreached),
                    }
                }
                return Err(Unreached::all(failures));
            }
            Connector::Direct {
                addresses,
                device,
                host,
            } => {
                let (address, channel) = direct(addresses, device, host).await?;
                return Ok(Established {
                    reader: Box::new(channel.reader),
                    writer: Box::new(channel.writer),
                    secret: String::new(),
                    route: Route::Direct(address),
                    index: None,
                    _child: None,
                });
            }
            Connector::Command { program, args } => {
                let (child, reader, writer) = command(program, args).await?;
                return Ok(Established {
                    reader: Box::new(reader),
                    writer: Box::new(writer),
                    secret: String::new(),
                    route: Route::Command,
                    index: None,
                    _child: Some(child),
                });
            }
            Connector::Socket { socket, secret } => (socket.clone(), secret.clone()),
            Connector::Launch(launcher) => {
                let launcher = launcher.clone();
                let registration: Registration = tokio::task::spawn_blocking(move || {
                    launcher
                        .ensure(&|_| {})
                        .map(|(registration, _)| registration)
                })
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
                (registration.socket, registration.secret)
            }
        };
        let stream = crate::net::connect_async(&socket)
            .await
            .map_err(|e| Unreached::from(format!("{}: {e}", socket.display())))?;
        let (reader, writer) = crate::net::split(stream);
        Ok(Established {
            reader: Box::new(reader),
            writer: Box::new(writer),
            secret,
            route: Route::Local,
            index: None,
            _child: None,
        })
    })
}

/// Starts `program` with `args`, and reads its output up to
/// [`LINK_MARKER`]. Answers the running program, and its output and input
/// for the frames, or why it did not reach its host, from what it said on
/// its error output.
async fn command(
    program: &std::path::Path,
    args: &[String],
) -> Result<
    (
        tokio::process::Child,
        tokio::process::ChildStdout,
        tokio::process::ChildStdin,
    ),
    String,
> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt};
    let mut command = tokio::process::Command::new(program);
    // the app has no console for the command to show
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    let mut child = command
        .args(args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("{}: {e}", program.display()))?;
    let mut stdout = child.stdout.take().expect("stdout is piped");
    let stdin = child.stdin.take().expect("stdin is piped");
    // the last line it wrote on its error output, which says why it failed
    let said = Arc::new(Mutex::new(String::new()));
    if let Some(stderr) = child.stderr.take() {
        let said = said.clone();
        tokio::spawn(async move {
            let mut lines = tokio::io::BufReader::new(stderr).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if !line.trim().is_empty() {
                    *said.lock().unwrap_or_else(|e| e.into_inner()) = line.trim().to_string();
                }
            }
        });
    }
    // byte by byte, so that nothing of the first frame is read with it
    let marked = async {
        let mut seen = Vec::new();
        let mut byte = [0u8; 1];
        while !seen.ends_with(LINK_MARKER) {
            if stdout
                .read(&mut byte)
                .await
                .ok()
                .filter(|&n| n == 1)
                .is_none()
                || seen.len() > 1 << 20
            {
                return false;
            }
            seen.push(byte[0]);
        }
        true
    };
    let reached = tokio::time::timeout(COMMAND_WITHIN, marked).await;
    if reached == Ok(true) {
        return Ok((child, stdout, stdin));
    }
    // give its error output a moment to arrive
    let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    let said = said.lock().unwrap_or_else(|e| e.into_inner()).clone();
    Err(match (reached, said.is_empty()) {
        (_, false) => said,
        (Err(_), true) => "the host did not answer in time".to_string(),
        (Ok(_), true) => "the connection to the host closed".to_string(),
    })
}

/// The first of `addresses` where the host `host` accepts this computer,
/// `device`, through the encrypted channel, or why none does.
pub async fn reachable(
    addresses: &[std::net::SocketAddr],
    device: &pinrail_channel::Keys,
    host: &pinrail_channel::PublicKey,
) -> Result<std::net::SocketAddr, String> {
    direct(addresses, device, host)
        .await
        .map(|(address, _)| address)
        .map_err(|unreached| unreached.reason)
}

/// A channel to the host at the first of `addresses` that answers, all
/// tried at once.
async fn direct(
    addresses: &[std::net::SocketAddr],
    device: &pinrail_channel::Keys,
    host: &pinrail_channel::PublicKey,
) -> Result<
    (
        std::net::SocketAddr,
        pinrail_channel::Channel<tokio::net::tcp::OwnedReadHalf, tokio::net::tcp::OwnedWriteHalf>,
    ),
    Unreached,
> {
    let mut tries = tokio::task::JoinSet::new();
    for &address in addresses {
        let (device, host) = (device.clone(), *host);
        tries.spawn(async move {
            let channel = async {
                let stream = tokio::net::TcpStream::connect(address)
                    .await
                    .map_err(|e| (e.to_string(), false))?;
                let _ = stream.set_nodelay(true);
                let (reader, writer) = stream.into_split();
                pinrail_channel::connect(reader, writer, &device, &host)
                    .await
                    .map_err(|e| {
                        let refused = matches!(e, pinrail_channel::Error::Closed);
                        (e.to_string(), refused)
                    })
            };
            match tokio::time::timeout(DIRECT_WITHIN, channel).await {
                Ok(Ok(channel)) => Ok((address, channel)),
                Ok(Err((error, refused))) => Err(Unreached {
                    reason: format!("{address}: {error}"),
                    refused,
                }),
                Err(_) => Err(Unreached::from(format!("{address}: no answer"))),
            }
        });
    }
    let mut failures = Vec::new();
    while let Some(joined) = tries.join_next().await {
        match joined {
            Ok(Ok(found)) => return Ok(found),
            Ok(Err(unreached)) => failures.push(unreached),
            Err(error) => failures.push(Unreached::from(error.to_string())),
        }
    }
    if failures.is_empty() {
        failures.push(Unreached::from("no address to connect to".to_string()));
    }
    Err(Unreached::all(failures))
}
