//! Trusting a folder in an agent's own configuration file, for an agent
//! that asks about each new folder and has no argument to skip that. It is
//! used only for the folder Pinrail keeps the chats in.

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{Map, Value};

/// Has `agent` trust `chats`, the folder of the chats' folders, which must
/// exist. Answers whether that changed its configuration.
pub fn trust_chats(
    agent: &dyn crate::Agent,
    home: &Path,
    env: crate::agent::Env,
    chats: &Path,
) -> io::Result<bool> {
    // the agent names the folder it is in by its real path
    let chats = std::fs::canonicalize(chats)?;
    let chats = chats.to_string_lossy();
    // without the prefix Windows gives a real path
    let chats = chats.strip_prefix(r"\\?\").unwrap_or(&chats);
    agent.trust_folder(home, env, chats)
}

/// How long to wait for the agent to finish writing its file.
const LOCK_WAIT: Duration = Duration::from_secs(2);

/// How old a lock is when whoever took it has gone, as Claude Code's own
/// locks are.
const LOCK_STALE: Duration = Duration::from_secs(10);

/// Changes the JSON object in `file` with `change`, which answers whether it
/// changed anything, and returns that. The comment lines the file starts
/// with stay. A file that is missing, or that is no JSON object, is left
/// alone, with an error.
pub(crate) fn edit(
    file: &Path,
    change: impl FnOnce(&mut Map<String, Value>) -> bool,
) -> io::Result<bool> {
    // beside the path as given: Claude Code locks a link, not its target
    let _lock = Lock::take(file)?;
    // a link to the file stays one
    let file = std::fs::canonicalize(file)?;
    let text = std::fs::read_to_string(&file)?;
    let json = text
        .split_inclusive('\n')
        .take_while(|line| line.trim_start().starts_with("//"))
        .map(str::len)
        .sum();
    let (comments, json) = text.split_at(json);
    let mut config: Map<String, Value> = serde_json::from_str(json)?;
    if !change(&mut config) {
        return Ok(false);
    }
    let text = format!("{comments}{}", serde_json::to_string_pretty(&config)?);
    // written beside it and renamed, so that the agent never reads half
    let fresh = file.with_extension(format!("pinrail-{}", std::process::id()));
    let written = write_as(&fresh, &text, &file).and_then(|()| std::fs::rename(&fresh, &file));
    if written.is_err() {
        let _ = std::fs::remove_file(&fresh);
    }
    written?;
    Ok(true)
}

/// Writes `text` to the new file `fresh`, which only those who may read
/// `file` can read.
fn write_as(fresh: &Path, text: &str, file: &Path) -> io::Result<()> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    // never readable by others, even before it has the file's permissions
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut out = options.open(fresh)?;
    out.set_permissions(std::fs::metadata(file)?.permissions())?;
    out.write_all(text.as_bytes())?;
    out.sync_all()
}

/// The lock Claude Code takes to write its file: a folder beside it.
struct Lock(PathBuf);

impl Lock {
    fn take(file: &Path) -> io::Result<Self> {
        let mut path = file.as_os_str().to_owned();
        path.push(".lock");
        let path = PathBuf::from(path);
        let deadline = Instant::now() + LOCK_WAIT;
        loop {
            match std::fs::create_dir(&path) {
                Ok(()) => return Ok(Lock(path)),
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e),
                Err(_) if stale(&path) => {
                    let _ = std::fs::remove_dir(&path);
                }
                Err(e) if Instant::now() > deadline => return Err(e),
                Err(_) => std::thread::sleep(Duration::from_millis(20)),
            }
        }
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir(&self.0);
    }
}

fn stale(lock: &Path) -> bool {
    std::fs::metadata(lock)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|at| SystemTime::now().duration_since(at).ok())
        .is_some_and(|age| age > LOCK_STALE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::adapter;

    fn trust(agent: &str, home: &Path, folder: &str) -> io::Result<bool> {
        adapter(agent)
            .unwrap()
            .trust_folder(home, &|_| None, folder)
    }

    fn read(file: &Path) -> Value {
        serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap()
    }

    #[test]
    fn claude_code_trusts_the_folder_and_keeps_the_rest_of_its_file() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join(".claude.json");
        let before = r#"{"zeta": 1, "projects": {"/code/api": {"hasTrustDialogAccepted": false}}, "alpha": [2]}"#;
        std::fs::write(&file, before).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o600)).unwrap();
        }
        assert!(trust("claude-code", home.path(), "/data/chats").unwrap());
        let mut after = read(&file);
        let projects = after["projects"].as_object_mut().unwrap();
        let entry = projects.remove("/data/chats").unwrap();
        assert_eq!(entry["hasTrustDialogAccepted"], true);
        assert_eq!(
            after.to_string(),
            before.replace(": ", ":").replace(", ", ",")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&file).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        // once is enough
        assert!(!trust("claude-code", home.path(), "/data/chats").unwrap());
        assert_eq!(std::fs::read_dir(home.path()).unwrap().count(), 1);
    }

    #[test]
    fn copilot_trusts_the_folder_and_keeps_its_comments() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir(home.path().join(".copilot")).unwrap();
        let file = home.path().join(".copilot/config.json");
        std::fs::write(&file, "// managed\n{\"trustedFolders\": [\"/code/api\"]}").unwrap();
        assert!(trust("copilot", home.path(), "/data/chats").unwrap());
        assert!(!trust("copilot", home.path(), "/data/chats").unwrap());
        let text = std::fs::read_to_string(&file).unwrap();
        let json: Value = serde_json::from_str(text.strip_prefix("// managed\n").unwrap()).unwrap();
        assert_eq!(
            json["trustedFolders"],
            serde_json::json!(["/code/api", "/data/chats"])
        );
    }

    #[test]
    fn a_file_that_is_missing_or_unreadable_is_left_alone() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join(".claude.json");
        assert!(trust("claude-code", home.path(), "/data/chats").is_err());
        assert!(!file.exists());
        for text in ["", "{\"projects\": ", "[]", "{\"projects\": []}"] {
            std::fs::write(&file, text).unwrap();
            assert!(!trust("claude-code", home.path(), "/data/chats").unwrap_or(false));
            assert_eq!(std::fs::read_to_string(&file).unwrap(), text);
        }
        // the others need no entry
        assert!(!trust("codex", home.path(), "/data/chats").unwrap());
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_file_is_locked_beside_the_link_and_stays_linked() {
        let home = tempfile::tempdir().unwrap();
        let dotfiles = tempfile::tempdir().unwrap();
        let real = dotfiles.path().join("claude.json");
        std::fs::write(&real, "{}").unwrap();
        let link = home.path().join(".claude.json");
        std::os::unix::fs::symlink(&real, &link).unwrap();
        let lock = Lock::take(&link).unwrap();
        std::thread::scope(|scope| {
            let trusting = scope.spawn(|| trust("claude-code", home.path(), "/data/chats"));
            std::thread::sleep(Duration::from_millis(100));
            assert_eq!(std::fs::read_to_string(&real).unwrap(), "{}");
            drop(lock);
            assert!(trusting.join().unwrap().unwrap());
        });
        assert!(link.is_symlink());
        assert!(read(&real)["projects"]["/data/chats"].is_object());
    }

    #[test]
    fn a_file_the_agent_is_writing_is_changed_after_it() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join(".claude.json");
        std::fs::write(&file, "{}").unwrap();
        let lock = Lock::take(&file).unwrap();
        std::thread::scope(|scope| {
            let trusting = scope.spawn(|| trust("claude-code", home.path(), "/data/chats"));
            std::thread::sleep(Duration::from_millis(100));
            std::fs::write(&file, "{\"written\": true}").unwrap();
            drop(lock);
            assert!(trusting.join().unwrap().unwrap());
        });
        assert_eq!(read(&file)["written"], true);
        assert!(read(&file)["projects"]["/data/chats"].is_object());
    }
}
