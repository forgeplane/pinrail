//! Pairing this computer with a server by code, without SSH. The person
//! runs `pinrail-host pair-code` on the server and pastes the link it
//! prints. This computer connects to the address in the link, proves the
//! link's one-time secret and sends its name. Both sides then show the same
//! six digits, and the server adds this computer to its paired devices
//! once the person there confirms them.

use std::time::Duration;

use pinrail_channel::{Keys, Reader, Writer};
use pinrail_host::frame::{Frame, FrameReader};
use pinrail_host::pairing::Link;
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio::net::tcp::{OwnedReadHalf, OwnedWriteHalf};

/// How long reaching the server may take.
const CONNECT_WITHIN: Duration = Duration::from_secs(5);

/// How long the server's answer may take: the person there has
/// [`pinrail_host::code_pairing::ANSWER_WITHIN`], and the answer travels after.
const ANSWER_WITHIN: Duration =
    Duration::from_secs(pinrail_host::code_pairing::ANSWER_WITHIN.as_secs() + 15);

/// A pairing that waits for the person at the server to confirm the code.
pub struct Asking {
    /// The six digits this computer shows, as `123 456`.
    pub code: String,
    reader: FrameReader<Reader<OwnedReadHalf>>,
    /// Held open until the server answers.
    _writer: Writer<OwnedWriteHalf>,
}

impl std::fmt::Debug for Asking {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Asking")
            .field("code", &self.code)
            .finish_non_exhaustive()
    }
}

/// Asks the server of `link` to pair this computer, `device`, named `name`.
pub async fn ask(link: &Link, device: &Keys, name: &str) -> Result<Asking, String> {
    let address = link.address;
    let stream = match tokio::time::timeout(CONNECT_WITHIN, TcpStream::connect(address)).await {
        Ok(Ok(stream)) => stream,
        Ok(Err(error)) => return Err(unreachable(&address, &error.to_string())),
        Err(_) => return Err(unreachable(&address, "it did not answer")),
    };
    let _ = stream.set_nodelay(true);
    let (reader, writer) = stream.into_split();
    let mut channel =
        pinrail_channel::connect_to_pair(reader, writer, device, &link.host, &link.secret)
            .await
            // the server answered, so a handshake cut short is a refusal:
            // a server closes the connection of a link it no longer takes
            .map_err(|error| match error {
                pinrail_channel::Error::TimedOut => unreachable(&address, "it did not answer"),
                _ => "The server refused the link. It works once, for 5 minutes: run \
                      pinrail-host pair-code there again for a new one."
                    .to_string(),
            })?;
    pinrail_host::frame::write(&mut channel.writer, &Frame::json(&json!({ "name": name })))
        .await
        .map_err(|error| unreachable(&address, &error.to_string()))?;
    Ok(Asking {
        code: pinrail_channel::pairing_code(&channel.handshake_hash),
        reader: FrameReader::new(channel.reader),
        _writer: channel.writer,
    })
}

impl Asking {
    /// Waits for the server's answer: whether the person there confirmed
    /// the code.
    pub async fn answer(mut self) -> Result<bool, String> {
        let frame = match tokio::time::timeout(ANSWER_WITHIN, self.reader.next()).await {
            Ok(Ok(Some(frame))) => frame,
            Ok(_) => return Err("The server closed the connection before it answered.".into()),
            Err(_) => return Err("The server did not answer in time.".into()),
        };
        serde_json::from_slice::<Value>(&frame.payload)
            .ok()
            .and_then(|answer| answer["paired"].as_bool())
            .ok_or_else(|| "The server's answer could not be read.".into())
    }
}

fn unreachable(address: &std::net::SocketAddr, why: &str) -> String {
    format!(
        "Pinrail could not reach the server at {address}: {why}. Check that the server is on \
         and that this computer can reach that address."
    )
}
