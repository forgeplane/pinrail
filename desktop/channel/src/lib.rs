//! The encrypted channel of the links that do not run over SSH: a host
//! reached directly, and a host or a phone reached through the relay.
//!
//! A channel runs over any byte stream. The device opens it with
//! [`connect`], and the host, or the core for a phone, answers with
//! [`accept`]. Each side has a key pair of its own, and the device knows
//! the host's public key from pairing. To pair by QR code, the two sides
//! use [`connect_to_pair`] and [`accept_to_pair`], which also prove that
//! both know the code's one-time secret.
//!
//! The handshake is Noise `IK`, or `IKpsk2` to pair. On the wire, the
//! device sends a byte that names the handshake and then its message, and
//! the host answers with its own; both messages have a fixed length. What
//! follows is described in [`stream`].
//!
//! A link compresses what it sends before it writes it to the channel,
//! because encrypted bytes do not compress.

mod stream;

use std::io;
use std::time::Duration;

use snow::params::DHChoice;
use snow::resolvers::{CryptoResolver, DefaultResolver};
use snow::{Builder, HandshakeState};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};

pub use stream::{Reader, Writer};

/// How long a handshake may take, on either side.
pub const HANDSHAKE_WITHIN: Duration = Duration::from_secs(5);

/// The length of the device's handshake message: its one-time key, its own
/// key encrypted, and the tag of an empty payload.
const DEVICE_MESSAGE: usize = 32 + (32 + 16) + 16;
/// The length of the host's: its one-time key and the tag of an empty
/// payload.
const HOST_MESSAGE: usize = 32 + 16;

/// A public key, which names a device or a host.
pub type PublicKey = [u8; 32];

/// The one-time secret of a pairing code.
pub type PairingSecret = [u8; 32];

/// The key pair of a device or a host.
#[derive(Clone)]
pub struct Keys {
    private: [u8; 32],
    public: PublicKey,
}

impl Keys {
    /// A new key pair, from the system's random numbers.
    pub fn generate() -> io::Result<Self> {
        let pair = Builder::new(Handshake::Paired.params())
            .generate_keypair()
            .map_err(io::Error::other)?;
        let private = pair.private.try_into().expect("a key of 32 bytes");
        Ok(Self::from_private(private))
    }

    /// The key pair of a private key that was stored.
    pub fn from_private(private: [u8; 32]) -> Self {
        let mut pair = DefaultResolver
            .resolve_dh(&DHChoice::Curve25519)
            .expect("snow is built with Curve25519");
        pair.set(&private);
        Self {
            private,
            public: pair.pubkey().try_into().expect("a key of 32 bytes"),
        }
    }

    /// The private key, to store it.
    pub fn private(&self) -> &[u8; 32] {
        &self.private
    }

    pub fn public(&self) -> &PublicKey {
        &self.public
    }
}

/// Without the private key, so that no log holds it.
impl std::fmt::Debug for Keys {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Keys")
            .field("public", &self.public)
            .finish_non_exhaustive()
    }
}

/// Why a channel could not be opened.
#[derive(Debug)]
pub enum Error {
    /// The stream failed.
    Io(io::Error),
    /// The other side closed the stream during the handshake. A host does
    /// so when it does not know the device.
    Closed,
    /// The handshake took longer than [`HANDSHAKE_WITHIN`].
    TimedOut,
    /// The device asked for a handshake that is not offered: another
    /// version's, or pairing while the host is not pairing.
    NotOffered(u8),
    /// The device proved its key, and the key is not paired.
    Unpaired(PublicKey),
    /// The other side does not have the expected key or pairing secret, or
    /// a message was changed on the way.
    Refused,
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Error::Io(error) => write!(f, "{error}"),
            Error::Closed => write!(f, "the other side closed the connection in the handshake"),
            Error::TimedOut => write!(f, "the handshake did not finish in time"),
            Error::NotOffered(byte) => write!(f, "the handshake {byte} is not offered"),
            Error::Unpaired(_) => write!(f, "the device is not paired"),
            Error::Refused => write!(f, "the other side could not prove its key"),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Io(error) => Some(error),
            _ => None,
        }
    }
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::UnexpectedEof => Error::Closed,
            _ => Error::Io(error),
        }
    }
}

/// An open channel. Its two directions can be used on separate tasks.
#[derive(Debug)]
pub struct Channel<R, W> {
    pub reader: Reader<R>,
    pub writer: Writer<W>,
    /// The other side's key.
    pub peer: PublicKey,
    /// A hash of the whole handshake, the same on both sides and on no
    /// other channel. The code that two people compare is derived from it.
    pub handshake_hash: [u8; 32],
}

/// Opens a channel to the host whose key is `host`.
pub async fn connect<R, W>(
    reader: R,
    writer: W,
    keys: &Keys,
    host: &PublicKey,
) -> Result<Channel<R, W>, Error>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    in_time(device(reader, writer, keys, host, None)).await
}

/// Opens a channel to a host that is pairing, with the secret of its code.
pub async fn connect_to_pair<R, W>(
    reader: R,
    writer: W,
    keys: &Keys,
    host: &PublicKey,
    secret: &PairingSecret,
) -> Result<Channel<R, W>, Error>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    in_time(device(reader, writer, keys, host, Some(secret))).await
}

/// Answers a device whose key `paired` accepts. Nothing is sent to any
/// other.
pub async fn accept<R, W>(
    reader: R,
    writer: W,
    keys: &Keys,
    paired: impl FnOnce(&PublicKey) -> bool,
) -> Result<Channel<R, W>, Error>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    in_time(host(reader, writer, keys, None, paired)).await
}

/// Answers a device that has the secret of the pairing code, whatever its
/// key, which [`Channel::peer`] gives.
pub async fn accept_to_pair<R, W>(
    reader: R,
    writer: W,
    keys: &Keys,
    secret: &PairingSecret,
) -> Result<Channel<R, W>, Error>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    in_time(host(reader, writer, keys, Some(secret), |_| true)).await
}

/// What [`accept_or_pair`] took: a paired device, or a device that has the
/// pairing code's secret.
#[derive(Debug)]
pub enum Accepted<R, W> {
    Paired(Channel<R, W>),
    Pairing(Channel<R, W>),
}

/// Answers a device whose key `paired` accepts, as [`accept`] does, and
/// also, while `secret` is given, a device that has the secret of the
/// pairing code, as [`accept_to_pair`] does.
pub async fn accept_or_pair<R, W>(
    mut reader: R,
    writer: W,
    keys: &Keys,
    paired: impl FnOnce(&PublicKey) -> bool,
    secret: Option<&PairingSecret>,
) -> Result<Accepted<R, W>, Error>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    in_time(async move {
        let asked = reader.read_u8().await?;
        if asked == Handshake::Paired as u8 {
            answer(reader, writer, keys, None, paired)
                .await
                .map(Accepted::Paired)
        } else if asked == Handshake::Pairing as u8
            && let Some(secret) = secret
        {
            answer(reader, writer, keys, Some(secret), |_| true)
                .await
                .map(Accepted::Pairing)
        } else {
            Err(Error::NotOffered(asked))
        }
    })
    .await
}

/// The six digits that the people on both sides of a pairing compare, as
/// `123 456`. Both sides derive them from the handshake hash, which differs
/// on a channel that someone else opened in between.
pub fn pairing_code(handshake_hash: &[u8; 32]) -> String {
    let number = u32::from_be_bytes(handshake_hash[..4].try_into().expect("4 bytes")) % 1_000_000;
    format!("{:03} {:03}", number / 1000, number % 1000)
}

async fn in_time<T>(handshake: impl Future<Output = Result<T, Error>>) -> Result<T, Error> {
    tokio::time::timeout(HANDSHAKE_WITHIN, handshake)
        .await
        .unwrap_or(Err(Error::TimedOut))
}

/// The two handshakes, each named by the first byte a device sends. A
/// change to a handshake or to what follows it takes a new byte.
#[derive(Clone, Copy, PartialEq)]
enum Handshake {
    Paired = 1,
    Pairing = 2,
}

impl Handshake {
    fn of(secret: Option<&PairingSecret>) -> Self {
        if secret.is_some() {
            Handshake::Pairing
        } else {
            Handshake::Paired
        }
    }

    fn params(self) -> snow::params::NoiseParams {
        match self {
            Handshake::Paired => "Noise_IK_25519_ChaChaPoly_BLAKE2s",
            Handshake::Pairing => "Noise_IKpsk2_25519_ChaChaPoly_BLAKE2s",
        }
        .parse()
        .expect("a pattern snow knows")
    }

    /// One side's state: the device's with the host's key, or the host's.
    fn state(
        self,
        keys: &Keys,
        host: Option<&PublicKey>,
        secret: Option<&PairingSecret>,
    ) -> Result<HandshakeState, snow::Error> {
        // both sides must agree on the byte, which is sent in the clear
        let prologue = [b"pinrail-channel".as_slice(), &[self as u8]].concat();
        let mut builder = Builder::new(self.params())
            .prologue(&prologue)?
            .local_private_key(&keys.private)?;
        if let Some(secret) = secret {
            builder = builder.psk(2, secret)?;
        }
        match host {
            Some(host) => builder.remote_public_key(host)?.build_initiator(),
            None => builder.build_responder(),
        }
    }
}

async fn device<R, W>(
    mut reader: R,
    mut writer: W,
    keys: &Keys,
    host: &PublicKey,
    secret: Option<&PairingSecret>,
) -> Result<Channel<R, W>, Error>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let handshake = Handshake::of(secret);
    let mut state = handshake
        .state(keys, Some(host), secret)
        .map_err(|_| Error::Refused)?;
    let mut first = [0u8; 1 + DEVICE_MESSAGE];
    first[0] = handshake as u8;
    state
        .write_message(&[], &mut first[1..])
        .map_err(|_| Error::Refused)?;
    writer.write_all(&first).await?;
    writer.flush().await?;

    let mut answer = [0u8; HOST_MESSAGE];
    reader.read_exact(&mut answer).await?;
    state
        .read_message(&answer, &mut [])
        .map_err(|_| Error::Refused)?;
    let mut channel = open(reader, writer, state, *host)?;
    // proves to the host that this device is there now; what the caller
    // writes next follows without waiting
    channel.writer.confirm().await?;
    Ok(channel)
}

async fn host<R, W>(
    mut reader: R,
    writer: W,
    keys: &Keys,
    secret: Option<&PairingSecret>,
    paired: impl FnOnce(&PublicKey) -> bool,
) -> Result<Channel<R, W>, Error>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let asked = reader.read_u8().await?;
    if asked != Handshake::of(secret) as u8 {
        return Err(Error::NotOffered(asked));
    }
    answer(reader, writer, keys, secret, paired).await
}

/// The host's part of the handshake, after the byte that names it.
async fn answer<R, W>(
    mut reader: R,
    mut writer: W,
    keys: &Keys,
    secret: Option<&PairingSecret>,
    paired: impl FnOnce(&PublicKey) -> bool,
) -> Result<Channel<R, W>, Error>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let handshake = Handshake::of(secret);
    let mut first = [0u8; DEVICE_MESSAGE];
    reader.read_exact(&mut first).await?;
    let mut state = handshake
        .state(keys, None, secret)
        .map_err(|_| Error::Refused)?;
    state
        .read_message(&first, &mut [])
        .map_err(|_| Error::Refused)?;
    let device: PublicKey = state
        .get_remote_static()
        .and_then(|key| key.try_into().ok())
        .ok_or(Error::Refused)?;
    if !paired(&device) {
        return Err(Error::Unpaired(device));
    }
    let mut answer = [0u8; HOST_MESSAGE];
    state
        .write_message(&[], &mut answer)
        .map_err(|_| Error::Refused)?;
    writer.write_all(&answer).await?;
    writer.flush().await?;

    let mut channel = open(reader, writer, state, device)?;
    // the device's first message may be a copy of an old one, and only
    // this one shows that the device has the key, and the pairing secret
    channel.reader.confirmed().await?;
    Ok(channel)
}

fn open<R, W>(
    reader: R,
    writer: W,
    state: HandshakeState,
    peer: PublicKey,
) -> Result<Channel<R, W>, Error> {
    let handshake_hash = state
        .get_handshake_hash()
        .try_into()
        .expect("BLAKE2s gives 32 bytes");
    let transport = state
        .into_stateless_transport_mode()
        .map_err(|_| Error::Refused)?;
    let (reader, writer) = stream::halves(reader, writer, transport);
    Ok(Channel {
        reader,
        writer,
        peer,
        handshake_hash,
    })
}
