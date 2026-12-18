//! Files the person attaches to a message for a session on this machine,
//! uploaded by the core in parts: each part is written at its offset in a
//! `.part` file, in whatever order the parts arrive, and the finished file
//! takes its name in the session's folder, where the agent reads it.

use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};

use base64::Engine;
use serde_json::{Value, json};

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
        .open(folder.join(format!("{name}.part")))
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
    let part = folder.join(format!("{name}.part"));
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
