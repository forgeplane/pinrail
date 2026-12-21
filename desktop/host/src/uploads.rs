//! Files the person attaches to a message for a session on a server,
//! uploaded by the core in parts through the server's host.
//!
//! The host writes each part at its offset in a `.part` file named after
//! the upload, in whatever order the parts arrive, and the finished file
//! takes its name in the session's folder, where the agent reads it.
//!
//! The core keeps a window of parts in flight, which it sends behind every
//! other frame of the link. The queue the upload keeps on the way is the
//! shortest round trip among the last [`RECENT`] acknowledgements, less the
//! shortest seen: parts sent together wait behind each other, but only a
//! queue that lasts delays every part. The window grows
//! while that queue is below [`TARGET`], and shrinks when it is above. The
//! upload then uses the bandwidth the network has spare, and a keystroke
//! sent while it runs waits behind little more than [`TARGET`] of data.

use std::collections::VecDeque;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use base64::Engine;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt};

use crate::link::HostLink;

/// The bytes of one part.
pub const PART: usize = 4 * 1024;
/// The most parts in flight: 1 MiB.
const MAX_IN_FLIGHT: f64 = 256.0;
/// How much longer than the shortest round trip a part may take before the
/// window shrinks: the queue an upload may add on the way.
pub const TARGET: Duration = Duration::from_millis(4);

/// How many of the latest round trips the queue is judged by.
const RECENT: usize = 4;

/// The parts an upload keeps in flight.
#[derive(Debug)]
pub struct Window {
    parts: f64,
    /// The shortest round trip of a part so far.
    base: Option<Duration>,
    /// The round trips of the latest parts.
    recent: VecDeque<Duration>,
    /// Whether the window still doubles each round trip, until the first
    /// time a part queues.
    growing_fast: bool,
    /// When the window was last halved, so that it is halved at most once
    /// a round trip.
    halved: Option<Instant>,
}

impl Default for Window {
    fn default() -> Self {
        Self {
            parts: 1.0,
            base: None,
            recent: VecDeque::new(),
            growing_fast: true,
            halved: None,
        }
    }
}

impl Window {
    /// The parts to keep in flight.
    pub fn parts(&self) -> usize {
        self.parts as usize
    }

    /// Takes in a part acknowledged `took` after it was sent, at `now`.
    pub fn acknowledged(&mut self, took: Duration, now: Instant) {
        let base = self.base.map_or(took, |b| b.min(took));
        self.base = Some(base);
        self.recent.push_back(took);
        while self.recent.len() > RECENT {
            self.recent.pop_front();
        }
        let shortest = self.recent.iter().min().copied().unwrap_or(took);
        let queued = shortest.saturating_sub(base);
        if queued > TARGET * 2 {
            // far over the target: halve, once a round trip
            if self.halved.is_none_or(|at| now.duration_since(at) >= took) {
                self.parts /= 2.0;
                self.halved = Some(now);
            }
            self.growing_fast = false;
        } else if self.growing_fast && queued <= TARGET {
            // one more part for each acknowledged: double a round trip
            self.parts += 1.0;
        } else {
            // towards the target: up to one part a round trip either way
            self.growing_fast = false;
            let off = 1.0 - queued.as_secs_f64() / TARGET.as_secs_f64();
            self.parts += off.clamp(-1.0, 1.0) / self.parts;
        }
        self.parts = self.parts.clamp(1.0, MAX_IN_FLIGHT);
    }
}

/// Uploads what `reader` holds as `name` among the files of the session
/// `(agent, session)` on the host `link` reaches, and answers its path
/// there.
pub async fn send(
    link: &HostLink,
    agent: &str,
    session: &str,
    name: &str,
    reader: &mut (impl AsyncRead + Unpin),
) -> Result<String, String> {
    let upload = upload_id()?;
    let mut window = Window::default();
    let mut in_flight = tokio::task::JoinSet::new();
    let (mut offset, mut read_all) = (0u64, false);
    loop {
        while !read_all && in_flight.len() < window.parts() {
            let mut data = vec![0u8; PART];
            let read = read_up_to(reader, &mut data).await?;
            if read == 0 {
                read_all = true;
                break;
            }
            data.truncate(read);
            let params = json!({
                "agent": agent,
                "session": session,
                "name": name,
                "upload": upload,
                "offset": offset,
                "data": base64::engine::general_purpose::STANDARD.encode(&data),
            });
            offset += read as u64;
            let link = link.clone();
            in_flight.spawn(async move {
                let sent = Instant::now();
                link.call_bulk("machine.upload", params)
                    .await
                    .map(|_| sent.elapsed())
            });
        }
        let Some(acknowledged) = in_flight.join_next().await else {
            break;
        };
        let took = acknowledged
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        window.acknowledged(took, Instant::now());
    }
    let done = link
        .call(
            "machine.upload_done",
            json!({
                "agent": agent, "session": session, "name": name, "upload": upload, "size": offset,
            }),
        )
        .await
        .map_err(|e| e.to_string())?;
    done["path"]
        .as_str()
        .map(str::to_string)
        .ok_or_else(|| "the server did not say where the file went".to_string())
}

/// Fills `buffer` from `reader`, or as much of it as it has left.
async fn read_up_to(
    reader: &mut (impl AsyncRead + Unpin),
    buffer: &mut [u8],
) -> Result<usize, String> {
    let mut filled = 0;
    while filled < buffer.len() {
        let n = reader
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

/// The folder of a session's files under the data folder, as the core
/// keeps them on its own computer.
fn folder(data_dir: &Path, agent: &str, session: &str) -> Result<PathBuf, String> {
    for part in [agent, session] {
        if part.is_empty() || part.starts_with('.') || part.contains(['/', '\\']) {
            return Err(format!("{part:?} cannot name a folder"));
        }
    }
    Ok(data_dir
        .join("sessions")
        .join(agent)
        .join(session)
        .join("files"))
}

/// A new upload's id, which names its part file, so that the parts of an
/// upload cut short are not taken for those of the next.
fn upload_id() -> Result<String, String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// The part file of the upload `params` names: `<name>.<upload>.part`, or
/// `<name>.part` from a core that gives no upload id.
fn part_file(folder: &Path, name: &str, params: &Value) -> Result<PathBuf, String> {
    match params["upload"].as_str() {
        None => Ok(folder.join(format!("{name}.part"))),
        Some(upload)
            if !upload.is_empty()
                && upload.len() <= 32
                && upload.chars().all(|c| c.is_ascii_hexdigit()) =>
        {
            Ok(folder.join(format!("{name}.{upload}.part")))
        }
        Some(upload) => Err(format!("{upload:?} is not an upload id")),
    }
}

/// A file's name in the folder: one part of a path, not hidden.
fn checked(name: &str) -> Result<&str, String> {
    if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\']) {
        return Err(format!("{name:?} cannot name a file"));
    }
    Ok(name)
}

/// Writes one part, `data` in base64, at `offset` in the file being
/// uploaded as `name`.
pub fn write(data_dir: &Path, params: &Value) -> Result<Value, String> {
    let text = |key: &str| params[key].as_str().unwrap_or_default();
    let folder = folder(data_dir, text("agent"), text("session"))?;
    let name = checked(text("name"))?;
    let part = part_file(&folder, name, params)?;
    let offset = params["offset"]
        .as_u64()
        .ok_or("the part needs its offset")?;
    let data = base64::engine::general_purpose::STANDARD
        .decode(text("data"))
        .map_err(|e| format!("the part is not base64: {e}"))?;
    fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(false)
        .open(part)
        .map_err(|e| e.to_string())?;
    write_at(&file, &data, offset).map_err(|e| e.to_string())?;
    Ok(json!({ "written": data.len() }))
}

#[cfg(unix)]
fn write_at(file: &fs::File, data: &[u8], offset: u64) -> std::io::Result<()> {
    std::os::unix::fs::FileExt::write_all_at(file, data, offset)
}

#[cfg(windows)]
fn write_at(file: &fs::File, mut data: &[u8], mut offset: u64) -> std::io::Result<()> {
    while !data.is_empty() {
        let n = std::os::windows::fs::FileExt::seek_write(file, data, offset)?;
        data = &data[n..];
        offset += n as u64;
    }
    Ok(())
}

/// Gives the uploaded file its name once every part is written, when it
/// has the `size` the core sent, and answers its `path`.
pub fn finish(data_dir: &Path, params: &Value) -> Result<Value, String> {
    let text = |key: &str| params[key].as_str().unwrap_or_default();
    let folder = folder(data_dir, text("agent"), text("session"))?;
    let name = checked(text("name"))?;
    let size = params["size"].as_u64().ok_or("the upload needs its size")?;
    let part = part_file(&folder, name, params)?;
    // an empty file has no parts
    if size == 0 {
        fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        fs::write(&part, b"").map_err(|e| e.to_string())?;
    }
    let written = fs::metadata(&part).map_err(|e| e.to_string())?.len();
    if written != size {
        let _ = fs::remove_file(&part);
        return Err(format!("{written} of {size} bytes arrived"));
    }
    let path = folder.join(name);
    fs::rename(&part, &path).map_err(|e| e.to_string())?;
    Ok(json!({ "path": path }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(name: &str, offset: u64, data: &[u8]) -> Value {
        json!({
            "agent": "claude-code", "session": "s1", "name": name, "offset": offset,
            "data": base64::engine::general_purpose::STANDARD.encode(data),
        })
    }

    fn ms(n: u64) -> Duration {
        Duration::from_millis(n)
    }

    #[test]
    fn the_window_doubles_each_round_trip_until_a_queue_lasts() {
        let mut window = Window::default();
        let now = Instant::now();
        for _ in 0..7 {
            window.acknowledged(ms(50), now);
        }
        assert_eq!(window.parts(), 8);
        // parts that wait behind each other in a burst are no lasting queue
        for took in [53, 56, 59, 50] {
            window.acknowledged(ms(took), now);
        }
        assert_eq!(window.parts(), 12);
        // a queue of more than twice the target in each of the latest round
        // trips halves it, once a round trip
        for _ in 0..4 {
            window.acknowledged(ms(60), now);
        }
        assert_eq!(window.parts(), 7);
        window.acknowledged(ms(60), now);
        assert_eq!(window.parts(), 7);
        window.acknowledged(ms(60), now + ms(60));
        assert_eq!(window.parts(), 3);
    }

    #[test]
    fn past_the_first_queue_the_window_moves_slowly_towards_the_target() {
        let mut window = Window::default();
        let now = Instant::now();
        for _ in 0..7 {
            window.acknowledged(ms(50), now);
        }
        // a queue between the target and twice it ends the fast growth, and
        // shrinks the window a little
        for _ in 0..4 {
            window.acknowledged(ms(56), now);
        }
        assert!(!window.growing_fast);
        let shrunk = window.parts;
        assert!(shrunk < 11.0, "{window:?}");
        // within the target, it grows by less than a part a round trip
        for _ in 0..8 {
            window.acknowledged(ms(51), now);
        }
        assert!(
            window.parts > shrunk && window.parts < shrunk + 1.0,
            "{window:?}"
        );
    }

    #[test]
    fn parts_written_out_of_order_make_the_file_once_it_is_finished() {
        let data = tempfile::tempdir().unwrap();
        write(data.path(), &part("shot.png", 5, b"world")).unwrap();
        write(data.path(), &part("shot.png", 0, b"hello")).unwrap();
        let done = finish(
            data.path(),
            &json!({"agent": "claude-code", "session": "s1", "name": "shot.png", "size": 10}),
        )
        .unwrap();
        let path = data.path().join("sessions/claude-code/s1/files/shot.png");
        assert_eq!(done["path"], json!(path));
        assert_eq!(fs::read(&path).unwrap(), b"helloworld");
    }

    #[test]
    fn an_upload_cut_short_leaves_no_part_in_the_next_one() {
        let data = tempfile::tempdir().unwrap();
        let of = |upload: &str, offset: u64, bytes: &[u8]| {
            let mut params = part("a.bin", offset, bytes);
            params["upload"] = json!(upload);
            params
        };
        // an upload of 8 bytes that stops after its parts
        write(data.path(), &of("aa01", 0, b"1234")).unwrap();
        write(data.path(), &of("aa01", 4, b"5678")).unwrap();
        // then a smaller file of the same name
        write(data.path(), &of("bb02", 0, b"xy")).unwrap();
        let done = finish(
            data.path(),
            &json!({"agent": "claude-code", "session": "s1", "name": "a.bin",
                    "upload": "bb02", "size": 2}),
        )
        .unwrap();
        assert_eq!(fs::read(done["path"].as_str().unwrap()).unwrap(), b"xy");
    }

    #[test]
    fn an_upload_id_that_could_leave_the_folder_is_refused() {
        let data = tempfile::tempdir().unwrap();
        let mut params = part("a.bin", 0, b"x");
        params["upload"] = json!("../x");
        assert!(write(data.path(), &params).is_err());
    }

    #[test]
    fn a_file_missing_parts_is_refused() {
        let data = tempfile::tempdir().unwrap();
        write(data.path(), &part("a.txt", 0, b"abc")).unwrap();
        let finished = finish(
            data.path(),
            &json!({"agent": "claude-code", "session": "s1", "name": "a.txt", "size": 6}),
        );
        assert!(finished.is_err());
        assert!(
            !data
                .path()
                .join("sessions/claude-code/s1/files/a.txt")
                .exists()
        );
    }

    #[test]
    fn a_name_that_leaves_the_folder_is_refused() {
        let data = tempfile::tempdir().unwrap();
        assert!(write(data.path(), &part("../x", 0, b"a")).is_err());
        let mut outside = part("x", 0, b"a");
        outside["session"] = json!("..");
        assert!(write(data.path(), &outside).is_err());
    }
}
