//! Files attached to a message for a session on a server, uploaded to the
//! session's folder there through the server's host, so that the message
//! names a path the agent can open.
//!
//! A file goes in pieces, each acknowledged before the next. A piece is
//! sent as parts of [`PART`] bytes, which the link writes only while no
//! keystroke or other frame waits, so that typing stays responsive. A
//! piece starts at one part and doubles while its acknowledgement comes
//! back quickly, up to [`MAX_PIECE`], and halves when it comes back slowly.

use std::path::Path;
use std::time::{Duration, Instant};

use base64::Engine;
use pinrail_host::link::HostLink;
use serde_json::json;
use tokio::io::AsyncReadExt;

/// The bytes in one part, and the smallest piece.
pub const PART: usize = 4 * 1024;
/// The largest piece.
pub const MAX_PIECE: usize = 1024 * 1024;
/// A piece acknowledged within this time makes the next one larger, and
/// one that takes more than twice as long makes it smaller.
const QUICK: Duration = Duration::from_millis(250);

/// The size of the next piece after one of `piece` bytes was acknowledged
/// in `took`.
pub fn next_piece(piece: usize, took: Duration) -> usize {
    if took <= QUICK {
        (piece * 2).min(MAX_PIECE)
    } else if took > QUICK * 2 {
        (piece / 2).max(PART)
    } else {
        piece
    }
}

/// Uploads the file at `local` as `name` among the files of the session
/// `(agent, session)` on the server `link` reaches, and answers its path
/// there.
pub async fn upload(
    link: &HostLink,
    agent: &str,
    session: &str,
    name: &str,
    local: &Path,
) -> Result<String, String> {
    let mut file = tokio::fs::File::open(local)
        .await
        .map_err(|e| format!("{}: {e}", local.display()))?;
    let mut piece = PART;
    let mut offset = 0u64;
    let mut buffer = vec![0u8; MAX_PIECE];
    loop {
        let read = read_up_to(&mut file, &mut buffer[..piece]).await?;
        if read == 0 {
            break;
        }
        let started = Instant::now();
        let parts = buffer[..read].chunks(PART).enumerate().map(|(i, data)| {
            link.call_bulk(
                "machine.upload",
                json!({
                    "agent": agent,
                    "session": session,
                    "name": name,
                    "offset": offset + (i * PART) as u64,
                    "data": base64::engine::general_purpose::STANDARD.encode(data),
                }),
            )
        });
        for written in futures_util::future::join_all(parts).await {
            written.map_err(|e| e.to_string())?;
        }
        offset += read as u64;
        piece = next_piece(piece, started.elapsed());
    }
    let done = link
        .call(
            "machine.upload_done",
            json!({ "agent": agent, "session": session, "name": name, "size": offset }),
        )
        .await
        .map_err(|e| e.to_string())?;
    done["path"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| "the server did not say where the file went".to_string())
}

/// Fills `buffer` from `file`, or as much of it as the file has left.
async fn read_up_to(file: &mut tokio::fs::File, buffer: &mut [u8]) -> Result<usize, String> {
    let mut filled = 0;
    while filled < buffer.len() {
        let n = file
            .read(&mut buffer[filled..])
            .await
            .map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    Ok(filled)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_piece_grows_while_it_is_acknowledged_quickly_and_shrinks_when_slowly() {
        let quick = Duration::from_millis(20);
        let slow = Duration::from_secs(1);
        assert_eq!(next_piece(PART, quick), 2 * PART);
        assert_eq!(next_piece(MAX_PIECE, quick), MAX_PIECE);
        assert_eq!(next_piece(8 * PART, slow), 4 * PART);
        assert_eq!(next_piece(PART, slow), PART);
        assert_eq!(next_piece(8 * PART, Duration::from_millis(400)), 8 * PART);
    }
}
