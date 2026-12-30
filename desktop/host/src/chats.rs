//! The folders of the chats another computer starts here: sessions with no
//! folder of the person's. They are kept apart from those of a Pinrail app
//! on this machine, which deletes the ones it does not know.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

/// The folder that holds the chats' folders.
pub fn root(data_dir: &Path) -> PathBuf {
    data_dir.join("host").join("chats")
}

fn folder(data_dir: &Path, session: &str) -> Result<PathBuf, String> {
    let named = session.starts_with("ses_")
        && session
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if !named {
        return Err(format!("{session:?} is not a session's id"));
    }
    Ok(root(data_dir).join(session))
}

/// Makes the folder of the chat `session`, unless it is there, has the
/// agent trust the chats' folders, and returns its path.
pub fn make(
    data_dir: &Path,
    home: &Path,
    vars: &[(String, String)],
    agent: &str,
    session: &str,
) -> Result<Value, String> {
    let adapter = pinrail_runtime::adapter(agent).ok_or("no such agent")?;
    let folder = folder(data_dir, session)?;
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let env = |key: &str| {
        vars.iter()
            .find(|(k, _)| k == key)
            .map(|(_, value)| value.clone())
    };
    // when that fails, the agent asks the person
    let _ = pinrail_runtime::trust_chats(adapter, home, &env, &root(data_dir));
    Ok(json!({ "path": folder }))
}

/// Deletes the folder of the chat `session`, if it is there.
pub fn remove(data_dir: &Path, session: &str) -> Result<Value, String> {
    match std::fs::remove_dir_all(folder(data_dir, session)?) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(json!({})),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_chats_own_folder_is_made_and_removed() {
        let home = tempfile::tempdir().unwrap();
        let data = home.path().join("data");
        let made = make(&data, home.path(), &[], "codex", "ses_01A").unwrap();
        let folder = PathBuf::from(made["path"].as_str().unwrap());
        assert!(folder.is_dir());
        for other in ["", "..", "ses_/../..", "ses_..", "host"] {
            assert!(
                make(&data, home.path(), &[], "codex", other).is_err(),
                "{other}"
            );
            assert!(remove(&data, other).is_err(), "{other}");
        }
        assert!(folder.is_dir());
        remove(&data, "ses_01A").unwrap();
        assert!(!folder.exists());
        // again, as when the answer was lost
        remove(&data, "ses_01A").unwrap();
    }
}
