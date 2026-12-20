//! What a channel carries after its handshake: messages of at most 65,535
//! encrypted bytes, each after its length as two big-endian bytes.
//!
//! Each direction numbers its messages from 0, and a message opens only
//! under its own number, which is not sent. A message that was changed,
//! repeated, left out or moved therefore fails to open, and ends the
//! direction: every later read fails too. An empty message ends a
//! direction in order, so that a stream that was cut is told from one that
//! finished. The first message of the device is empty too, and completes
//! the handshake.

use std::io;
use std::pin::Pin;
use std::sync::Arc;
use std::task::{Context, Poll, ready};

use snow::StatelessTransportState;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

use crate::Error;

const LENGTH: usize = 2;
const TAG: usize = 16;
const MAX_MESSAGE: usize = 65_535;
/// The most a message carries.
const MAX_PLAIN: usize = MAX_MESSAGE - TAG;

pub(crate) fn halves<R, W>(
    reader: R,
    writer: W,
    transport: StatelessTransportState,
) -> (Reader<R>, Writer<W>) {
    let transport = Arc::new(transport);
    (
        Reader {
            inner: reader,
            transport: transport.clone(),
            number: 0,
            received: vec![0; LENGTH + MAX_MESSAGE],
            start: 0,
            end: 0,
            plain: vec![0; MAX_PLAIN],
            plain_start: 0,
            plain_end: 0,
            state: State::Open,
        },
        Writer {
            inner: writer,
            transport,
            number: 0,
            message: Vec::with_capacity(LENGTH + MAX_MESSAGE),
            sent: 0,
            ended: false,
        },
    )
}

#[derive(Clone, Copy, PartialEq)]
enum State {
    Open,
    /// The other side finished.
    Ended,
    /// A message did not open, or the stream was cut.
    Broken(io::ErrorKind, &'static str),
}

/// A channel's reading side. A read that is dropped while it waits loses
/// nothing.
pub struct Reader<R> {
    inner: R,
    transport: Arc<StatelessTransportState>,
    /// The number of the next message.
    number: u64,
    /// What was read of the stream and not opened yet, `start..end`.
    received: Vec<u8>,
    start: usize,
    end: usize,
    /// What was opened and not given to the caller yet.
    plain: Vec<u8>,
    plain_start: usize,
    plain_end: usize,
    state: State,
}

impl<R: AsyncRead + Unpin> Reader<R> {
    /// Waits for the device's first message, which must be empty.
    pub(crate) async fn confirmed(&mut self) -> Result<(), Error> {
        std::future::poll_fn(|cx| self.poll_message(cx)).await?;
        if self.state != State::Ended {
            return Err(Error::Refused);
        }
        self.state = State::Open;
        Ok(())
    }

    fn broken<T>(&mut self, kind: io::ErrorKind, reason: &'static str) -> Poll<io::Result<T>> {
        self.state = State::Broken(kind, reason);
        Poll::Ready(Err(io::Error::new(kind, reason)))
    }

    /// Reads the next message and opens it into `plain`.
    fn poll_message(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        loop {
            let received = &self.received[self.start..self.end];
            if let Some(([a, b], rest)) = received.split_first_chunk::<LENGTH>() {
                let length = usize::from(u16::from_be_bytes([*a, *b]));
                if let Some(message) = rest.get(..length) {
                    let opened = self
                        .transport
                        .read_message(self.number, message, &mut self.plain);
                    let Ok(opened) = opened else {
                        return self.broken(
                            io::ErrorKind::InvalidData,
                            "a message of the encrypted channel was changed, repeated or moved",
                        );
                    };
                    self.number += 1;
                    self.start += LENGTH + length;
                    self.plain_start = 0;
                    self.plain_end = opened;
                    if opened == 0 {
                        self.state = State::Ended;
                    }
                    return Poll::Ready(Ok(()));
                }
            }
            // a whole message fits once it starts at the buffer's start
            self.received.copy_within(self.start..self.end, 0);
            self.end -= self.start;
            self.start = 0;
            let mut free = ReadBuf::new(&mut self.received[self.end..]);
            ready!(Pin::new(&mut self.inner).poll_read(cx, &mut free))?;
            let read = free.filled().len();
            if read == 0 {
                return self.broken(
                    io::ErrorKind::UnexpectedEof,
                    "the encrypted channel was cut",
                );
            }
            self.end += read;
        }
    }
}

impl<R: AsyncRead + Unpin> AsyncRead for Reader<R> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if buf.remaining() == 0 {
            return Poll::Ready(Ok(()));
        }
        if this.plain_start == this.plain_end {
            match this.state {
                State::Open => ready!(this.poll_message(cx))?,
                State::Ended => {}
                State::Broken(kind, reason) => {
                    return Poll::Ready(Err(io::Error::new(kind, reason)));
                }
            }
        }
        let plain = &this.plain[this.plain_start..this.plain_end];
        let given = plain.len().min(buf.remaining());
        buf.put_slice(&plain[..given]);
        this.plain_start += given;
        Poll::Ready(Ok(()))
    }
}

/// A channel's writing side. Each write makes one message, and the end of
/// the last one may wait for a flush.
pub struct Writer<W> {
    inner: W,
    transport: Arc<StatelessTransportState>,
    /// The number of the next message.
    number: u64,
    /// The last message, with its length, and how much of it was written.
    message: Vec<u8>,
    sent: usize,
    ended: bool,
}

impl<W: AsyncWrite + Unpin> Writer<W> {
    /// Sends the empty message that completes the handshake.
    pub(crate) async fn confirm(&mut self) -> io::Result<()> {
        self.seal(&[])?;
        tokio::io::AsyncWriteExt::flush(self).await
    }

    /// Makes the next message, once the last one is written.
    fn seal(&mut self, plain: &[u8]) -> io::Result<()> {
        let length = plain.len() + TAG;
        self.message.resize(LENGTH + length, 0);
        self.message[..LENGTH].copy_from_slice(&(length as u16).to_be_bytes());
        self.transport
            .write_message(self.number, plain, &mut self.message[LENGTH..])
            .map_err(io::Error::other)?;
        self.number += 1;
        self.sent = 0;
        Ok(())
    }

    /// Writes what is left of the last message.
    fn poll_sent(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        while self.sent < self.message.len() {
            let left = &self.message[self.sent..];
            let written = ready!(Pin::new(&mut self.inner).poll_write(cx, left))?;
            if written == 0 {
                return Poll::Ready(Err(io::ErrorKind::WriteZero.into()));
            }
            self.sent += written;
        }
        Poll::Ready(Ok(()))
    }
}

impl<W: AsyncWrite + Unpin> AsyncWrite for Writer<W> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        if this.ended {
            return Poll::Ready(Err(io::ErrorKind::BrokenPipe.into()));
        }
        // an empty message would end the direction
        if buf.is_empty() {
            return Poll::Ready(Ok(0));
        }
        ready!(this.poll_sent(cx))?;
        let plain = &buf[..buf.len().min(MAX_PLAIN)];
        this.seal(plain)?;
        // what the stream does not take now goes with the next call
        if let Poll::Ready(Err(error)) = this.poll_sent(cx) {
            return Poll::Ready(Err(error));
        }
        Poll::Ready(Ok(plain.len()))
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        ready!(this.poll_sent(cx))?;
        Pin::new(&mut this.inner).poll_flush(cx)
    }

    /// Tells the other side that nothing follows, and closes the stream.
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        ready!(this.poll_sent(cx))?;
        if !this.ended {
            this.seal(&[])?;
            this.ended = true;
            ready!(this.poll_sent(cx))?;
        }
        Pin::new(&mut this.inner).poll_shutdown(cx)
    }
}

impl<R> std::fmt::Debug for Reader<R> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Reader").finish_non_exhaustive()
    }
}

impl<W> std::fmt::Debug for Writer<W> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Writer").finish_non_exhaustive()
    }
}
