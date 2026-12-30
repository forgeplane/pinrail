//! The folders of the chats another computer starts here: sessions with no
//! folder of the person's. They are kept apart from those of a Pinrail app
//! on this machine, which removes the empty ones it does not know. The files
//! in them are the person's, and nothing here deletes them.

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_folder_named_by_a_session_is_made() {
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
        }
    }
}
