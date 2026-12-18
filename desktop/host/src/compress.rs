//! Compression of a link that crosses the network: when the core's hello
//! lists [`FEATURE`] and the host's reply does too, everything after the
//! hello goes through one zstd stream each way, at level 1. Each side
//! flushes its stream once it has written what it had queued, so that a
//! batch of frames arrives at once, and the stream keeps its dictionary
//! from one batch to the next, so that small frames compress well too.

use async_compression::Level;
use async_compression::tokio::bufread::ZstdDecoder;
use async_compression::tokio::write::ZstdEncoder;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite, BufReader};

/// The name of the feature in both hellos.
pub const FEATURE: &str = "zstd";

/// A link's reading side, compressed or not.
pub type Reader = Box<dyn AsyncRead + Unpin + Send>;
/// A link's writing side, compressed or not.
pub type Writer = Box<dyn AsyncWrite + Unpin + Send>;

/// Whether the `features` of a hello or its reply list compression.
pub fn listed(hello: &Value) -> bool {
    hello["features"]
        .as_array()
        .is_some_and(|features| features.iter().any(|f| f == FEATURE))
}

/// `reader`, decompressed.
pub fn reader<R: AsyncRead + Unpin + Send + 'static>(reader: R) -> Reader {
    Box::new(ZstdDecoder::new(BufReader::new(reader)))
}

/// `writer`, compressed at level 1.
pub fn writer<W: AsyncWrite + Unpin + Send + 'static>(writer: W) -> Writer {
    Box::new(ZstdEncoder::with_quality(writer, Level::Precise(1)))
}
