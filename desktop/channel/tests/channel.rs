//! Channels over in-memory streams, and a relay between the two sides
//! that can read and change what passes.

use std::io::ErrorKind;
use std::time::Duration;

use pinrail_channel::{Channel, Error, HANDSHAKE_WITHIN, Keys, PublicKey};
use tokio::io::{
    AsyncReadExt, AsyncWriteExt, DuplexStream, ReadHalf, WriteHalf, duplex, sink, split,
};

type Half = Channel<ReadHalf<DuplexStream>, WriteHalf<DuplexStream>>;

/// A device and a host connected by a stream that holds `buffer` bytes.
async fn channel(buffer: usize) -> (Half, Half) {
    let (device, host) = (Keys::generate().unwrap(), Keys::generate().unwrap());
    let (near, far) = duplex(buffer);
    let ((near_r, near_w), (far_r, far_w)) = (split(near), split(far));
    let (near, far) = tokio::join!(
        pinrail_channel::connect(near_r, near_w, &device, host.public()),
        pinrail_channel::accept(far_r, far_w, &host, |key| key == device.public()),
    );
    let (near, far) = (near.unwrap(), far.unwrap());
    assert_eq!(&near.peer, host.public());
    assert_eq!(&far.peer, device.public());
    (near, far)
}

/// The messages a device sends for `writes`, one for each write, as they
/// are on the wire, and the host's reading side, which gets what the test
/// puts in the stream.
async fn messages(writes: &[&[u8]]) -> (Vec<Vec<u8>>, Half, WriteHalf<DuplexStream>) {
    let (device, host) = (Keys::generate().unwrap(), Keys::generate().unwrap());
    let (near, relay_near) = duplex(1 << 20);
    let (far, relay_far) = duplex(1 << 20);
    let ((near_r, near_w), (far_r, far_w)) = (split(near), split(far));
    let (mut from_device, mut to_device) = split(relay_near);
    let (mut from_host, mut to_host) = split(relay_far);
    let relay = async {
        let mut first = [0u8; 97 + 18];
        from_device.read_exact(&mut first[..97]).await.unwrap();
        to_host.write_all(&first[..97]).await.unwrap();
        let mut answer = [0u8; 48];
        from_host.read_exact(&mut answer).await.unwrap();
        to_device.write_all(&answer).await.unwrap();
        // the message that completes the handshake
        from_device.read_exact(&mut first[97..]).await.unwrap();
        to_host.write_all(&first[97..]).await.unwrap();
    };
    let (near, far, ()) = tokio::join!(
        pinrail_channel::connect(near_r, near_w, &device, host.public()),
        pinrail_channel::accept(far_r, far_w, &host, |_| true),
        relay,
    );
    let mut near = near.unwrap();
    let mut carried = Vec::new();
    for write in writes {
        near.writer.write_all(write).await.unwrap();
        near.writer.flush().await.unwrap();
        let length = from_device.read_u16().await.unwrap();
        let mut message = length.to_be_bytes().to_vec();
        message.resize(2 + usize::from(length), 0);
        from_device.read_exact(&mut message[2..]).await.unwrap();
        carried.push(message);
    }
    (carried, far.unwrap(), to_host)
}

/// Reads until the channel ends or fails, and checks that a failure lasts.
async fn read_all(channel: &mut Half) -> (Vec<u8>, Option<ErrorKind>) {
    let mut read = Vec::new();
    match channel.reader.read_to_end(&mut read).await {
        Ok(_) => (read, None),
        Err(error) => {
            let again = channel.reader.read_u8().await.unwrap_err();
            assert_eq!(again.kind(), error.kind());
            (read, Some(error.kind()))
        }
    }
}

fn patterned(length: usize) -> Vec<u8> {
    (0..length).map(|i| (i % 251) as u8).collect()
}

#[tokio::test]
async fn bytes_go_both_ways_at_once_whatever_the_stream_takes_at_a_time() {
    for buffer in [1, 100, 1 << 20] {
        let length = if buffer == 1 { 70_000 } else { 400_000 };
        let sent = patterned(length);
        let (mut near, mut far) = channel(buffer).await;
        let (mut at_near, mut at_far) = (Vec::new(), Vec::new());
        let (a, b, c, d) = tokio::join!(
            async {
                near.writer.write_all(&sent).await?;
                near.writer.shutdown().await
            },
            async {
                far.writer.write_all(&sent).await?;
                far.writer.shutdown().await
            },
            near.reader.read_to_end(&mut at_near),
            far.reader.read_to_end(&mut at_far),
        );
        a.unwrap();
        b.unwrap();
        c.unwrap();
        d.unwrap();
        assert!(
            at_near == sent && at_far == sent,
            "with a buffer of {buffer}"
        );
    }
}

#[tokio::test]
async fn nothing_that_is_sent_can_be_read_on_the_way() {
    let secret = b"the person's prompt";
    let (carried, mut far, mut to_host) = messages(&[secret]).await;
    assert!(!carried[0].windows(secret.len()).any(|w| w == secret));
    to_host.write_all(&carried[0]).await.unwrap();
    let mut read = vec![0; secret.len()];
    far.reader.read_exact(&mut read).await.unwrap();
    assert_eq!(read, secret);
}

#[tokio::test]
async fn a_changed_message_closes_the_channel() {
    // in its length, its first byte and its tag
    for at in [1, 2, 20] {
        let (mut carried, mut far, mut to_host) = messages(&[b"one", b"two"]).await;
        carried[1][at] ^= 1;
        to_host.write_all(&carried.concat()).await.unwrap();
        to_host.write_all(&[0; 64]).await.unwrap();
        let (read, failure) = read_all(&mut far).await;
        assert_eq!(read, b"one");
        assert_eq!(failure, Some(ErrorKind::InvalidData), "byte {at}");
    }
}

#[tokio::test]
async fn a_repeated_message_closes_the_channel() {
    let (carried, mut far, mut to_host) = messages(&[b"one", b"two"]).await;
    let repeated = [&carried[0][..], &carried[0], &carried[1]].concat();
    to_host.write_all(&repeated).await.unwrap();
    let (read, failure) = read_all(&mut far).await;
    assert_eq!(read, b"one");
    assert_eq!(failure, Some(ErrorKind::InvalidData));
}

#[tokio::test]
async fn messages_out_of_order_close_the_channel() {
    let (carried, mut far, mut to_host) = messages(&[b"one", b"two", b"three"]).await;
    let moved = [&carried[0][..], &carried[2], &carried[1]].concat();
    to_host.write_all(&moved).await.unwrap();
    let (read, failure) = read_all(&mut far).await;
    assert_eq!(read, b"one");
    assert_eq!(failure, Some(ErrorKind::InvalidData));
}

#[tokio::test]
async fn a_stream_that_is_cut_is_told_from_one_that_ended() {
    let (mut near, mut far) = channel(1 << 20).await;
    near.writer.write_all(b"all of it").await.unwrap();
    near.writer.shutdown().await.unwrap();
    assert_eq!(read_all(&mut far).await, (b"all of it".to_vec(), None));

    let (mut near, mut far) = channel(1 << 20).await;
    near.writer.write_all(b"some of it").await.unwrap();
    near.writer.flush().await.unwrap();
    drop(near);
    assert_eq!(
        read_all(&mut far).await,
        (b"some of it".to_vec(), Some(ErrorKind::UnexpectedEof))
    );
}

#[tokio::test]
async fn an_unpaired_device_is_refused_without_an_answer() {
    let (device, host) = (Keys::generate().unwrap(), Keys::generate().unwrap());
    let (near, far) = duplex(1024);
    let ((near_r, near_w), (far_r, far_w)) = (split(near), split(far));
    let (near, far) = tokio::join!(
        pinrail_channel::connect(near_r, near_w, &device, host.public()),
        pinrail_channel::accept(far_r, far_w, &host, |_| false),
    );
    assert!(matches!(far, Err(Error::Unpaired(key)) if key == *device.public()));
    assert!(matches!(near, Err(Error::Closed)));
}

#[tokio::test]
async fn a_host_with_another_key_is_refused() {
    let device = Keys::generate().unwrap();
    let (expected, actual) = (Keys::generate().unwrap(), Keys::generate().unwrap());
    let (near, far) = duplex(1024);
    let ((near_r, near_w), (far_r, far_w)) = (split(near), split(far));
    let (near, far) = tokio::join!(
        pinrail_channel::connect(near_r, near_w, &device, expected.public()),
        pinrail_channel::accept(far_r, far_w, &actual, |_| true),
    );
    assert!(matches!(far, Err(Error::Refused)));
    assert!(near.is_err());
}

#[tokio::test]
async fn a_copy_of_an_old_connection_is_refused() {
    let (device, host) = (Keys::generate().unwrap(), Keys::generate().unwrap());
    let (near, relay) = duplex(1024);
    let (near_r, near_w) = split(near);
    let mut relay = relay;
    let mut recorded = vec![0u8; 97];
    let (far, host_side) = duplex(1024);
    let (far_r, far_w) = split(far);
    let mut host_side = host_side;
    let record = async {
        relay.read_exact(&mut recorded).await.unwrap();
        host_side.write_all(&recorded).await.unwrap();
        let mut answer = [0u8; 48];
        host_side.read_exact(&mut answer).await.unwrap();
        relay.write_all(&answer).await.unwrap();
        let mut confirmation = [0u8; 18];
        relay.read_exact(&mut confirmation).await.unwrap();
        host_side.write_all(&confirmation).await.unwrap();
        recorded.extend(confirmation);
    };
    let (near, far, ()) = tokio::join!(
        pinrail_channel::connect(near_r, near_w, &device, host.public()),
        pinrail_channel::accept(far_r, far_w, &host, |_| true),
        record,
    );
    near.unwrap();
    far.unwrap();

    let again = pinrail_channel::accept(&recorded[..], sink(), &host, |_| true).await;
    assert!(matches!(
        again,
        Err(Error::Io(error)) if error.kind() == ErrorKind::InvalidData
    ));
}

#[tokio::test(start_paused = true)]
async fn a_side_that_stays_silent_is_given_up_on() {
    let keys = Keys::generate().unwrap();
    let (_near, far) = duplex(1024);
    let (far_r, far_w) = split(far);
    let started = tokio::time::Instant::now();
    let host = pinrail_channel::accept(far_r, far_w, &keys, |_| true).await;
    assert!(matches!(host, Err(Error::TimedOut)));
    assert!(started.elapsed() < HANDSHAKE_WITHIN + Duration::from_secs(1));
}

async fn pair(code: [u8; 32], typed: [u8; 32]) -> (Result<Half, Error>, Result<Half, Error>) {
    let (device, host) = (Keys::generate().unwrap(), Keys::generate().unwrap());
    let (near, far) = duplex(1024);
    let ((near_r, near_w), (far_r, far_w)) = (split(near), split(far));
    let (near, far) = tokio::join!(
        pinrail_channel::connect_to_pair(near_r, near_w, &device, host.public(), &typed),
        pinrail_channel::accept_to_pair(far_r, far_w, &host, &code),
    );
    if let Ok(far) = &far {
        assert_eq!(&far.peer, device.public());
    }
    (near, far)
}

#[tokio::test]
async fn pairing_needs_the_secret_of_the_code() {
    let (near, far) = pair([7; 32], [7; 32]).await;
    let (mut near, mut far) = (near.unwrap(), far.unwrap());
    assert_eq!(near.handshake_hash, far.handshake_hash);
    near.writer.write_all(b"MacBook").await.unwrap();
    near.writer.shutdown().await.unwrap();
    assert_eq!(read_all(&mut far).await, (b"MacBook".to_vec(), None));

    let (near, far) = pair([7; 32], [8; 32]).await;
    assert!(matches!(near, Err(Error::Refused)));
    assert!(matches!(far, Err(Error::Closed)));
}

#[tokio::test]
async fn a_host_that_is_not_pairing_refuses_to_pair() {
    let (device, host) = (Keys::generate().unwrap(), Keys::generate().unwrap());
    let (near, far) = duplex(1024);
    let ((near_r, near_w), (far_r, far_w)) = (split(near), split(far));
    let (near, far) = tokio::join!(
        pinrail_channel::connect_to_pair(near_r, near_w, &device, host.public(), &[7; 32]),
        pinrail_channel::accept(far_r, far_w, &host, |_| true),
    );
    assert!(matches!(far, Err(Error::NotOffered(2))));
    assert!(matches!(near, Err(Error::Closed)));
}

#[tokio::test]
async fn a_host_that_is_pairing_takes_paired_devices_and_the_code_alike() {
    use pinrail_channel::Accepted;
    let (device, host) = (Keys::generate().unwrap(), Keys::generate().unwrap());
    let accept = |secret: Option<[u8; 32]>, device: Keys, to_pair: Option<[u8; 32]>| {
        let host = host.clone();
        async move {
            let (near, far) = duplex(1024);
            let ((near_r, near_w), (far_r, far_w)) = (split(near), split(far));
            let connecting = async {
                match to_pair {
                    Some(typed) => {
                        pinrail_channel::connect_to_pair(
                            near_r,
                            near_w,
                            &device,
                            host.public(),
                            &typed,
                        )
                        .await
                    }
                    None => pinrail_channel::connect(near_r, near_w, &device, host.public()).await,
                }
            };
            let paired = *device.public();
            let accepting = pinrail_channel::accept_or_pair(
                far_r,
                far_w,
                &host,
                |key| *key == paired,
                secret.as_ref(),
            );
            let (near, far) = tokio::join!(connecting, accepting);
            (near, far)
        }
    };

    let (near, far) = accept(Some([7; 32]), device.clone(), None).await;
    assert!(near.is_ok());
    assert!(matches!(far, Ok(Accepted::Paired(c)) if &c.peer == device.public()));

    let stranger = Keys::generate().unwrap();
    let (near, far) = accept(Some([7; 32]), stranger.clone(), Some([7; 32])).await;
    let near = near.unwrap();
    let Ok(Accepted::Pairing(far)) = far else {
        panic!("not pairing: {far:?}");
    };
    assert_eq!(&far.peer, stranger.public());
    let code = pinrail_channel::pairing_code(&near.handshake_hash);
    assert_eq!(code, pinrail_channel::pairing_code(&far.handshake_hash));
    assert!(
        code.len() == 7
            && code.as_bytes()[3] == b' '
            && code.replace(' ', "").bytes().all(|b| b.is_ascii_digit()),
        "{code}"
    );

    // a wrong secret, or none while the host is not pairing
    let (near, far) = accept(Some([7; 32]), stranger.clone(), Some([8; 32])).await;
    assert!(matches!(near, Err(Error::Refused)), "{near:?}");
    assert!(matches!(far, Err(Error::Closed)), "{far:?}");
    let (_, far) = accept(None, stranger, Some([7; 32])).await;
    assert!(matches!(far, Err(Error::NotOffered(2))), "{far:?}");
}

#[test]
fn a_pairing_code_has_six_digits_with_leading_zeros() {
    let mut hash = [0u8; 32];
    assert_eq!(pinrail_channel::pairing_code(&hash), "000 000");
    hash[..4].copy_from_slice(&1_000_042u32.to_be_bytes());
    assert_eq!(pinrail_channel::pairing_code(&hash), "000 042");
}

#[test]
fn a_stored_private_key_gives_the_same_key_pair() {
    let keys = Keys::generate().unwrap();
    let stored: PublicKey = *Keys::from_private(*keys.private()).public();
    assert_eq!(&stored, keys.public());
    assert!(!format!("{keys:?}").contains(&format!("{:?}", keys.private())));
}
