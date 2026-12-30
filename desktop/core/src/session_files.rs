//! The files the person attaches to a session's prompts, such as a pasted
//! screenshot. Each is saved under `sessions/<agent>/<session>/files/`
//! with its own name, so that the agent can open it by its path, and the
//! folder goes when the session does.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::db::Db;
use crate::error::Error;

/// The most one file may be: 100 MB.
pub const MAX_BYTES: u64 = 100 * 1024 * 1024;

/// The longest name a saved file keeps.
const NAME_MAX: usize = 120;

#[derive(Debug)]
pub struct SessionFiles {
    root: PathBuf,
    /// the folders of the chats, see [`chats`]
    chats: PathBuf,
    db: Arc<Db>,
}

/// A file being written: its path, and the bytes so far.
pub struct Saving {
    path: PathBuf,
    file: Option<File>,
    written: u64,
}

impl SessionFiles {
    /// The files under `data_dir`, one folder per agent and session.
    pub fn new(data_dir: &Path, db: Arc<Db>) -> Self {
        Self {
            root: root(data_dir),
            chats: chats(data_dir),
            db,
        }
    }

    /// The folder of a session's files, which may not exist yet. `None`
    /// when the agent's or the session's name could not be a folder's.
    pub fn folder(&self, agent: &str, id: &str) -> Option<PathBuf> {
        (segment(agent) && segment(id)).then(|| self.root.join(agent).join(id).join("files"))
    }

    /// Starts saving a file named after `name` for a session the core
    /// knows, under a name no other of its files has.
    pub fn begin(&self, agent: &str, id: &str, name: &str) -> Result<Saving, Error> {
        let missing = || Error::NotFound(format!("session {id} of {agent}"));
        let folder = self.folder(agent, id).ok_or_else(missing)?;
        if !self.db.has_session(agent, id)? {
            return Err(missing());
        }
        create(&folder, name)
    }

    /// Starts saving a file named after `name` for a session not started
    /// yet, among the files of its `draft`, the id the window gives the
    /// new session box. A start takes them with [`take_staged`].
    pub fn stage(&self, draft: &str, name: &str) -> Result<Saving, Error> {
        let folder = staged_folder(&self.root, draft)
            .ok_or_else(|| Error::invalid("draft", "is not a draft's id"))?;
        create(&folder, name)
    }

    /// A saved file of the session, by the name it was saved under; `None`
    /// for any other name, such as one with a folder in it.
    /// It must be a plain file, in plain folders, of a session the core
    /// still knows.
    pub fn file(&self, agent: &str, id: &str, name: &str) -> Result<Option<PathBuf>, Error> {
        // a name the cleaning would change is not one a file was saved under
        if file_name(name) != name {
            return Ok(None);
        }
        let Some(folder) = self.folder(agent, id) else {
            return Ok(None);
        };
        let path = folder.join(name);
        let agent_folder = self.root.join(agent);
        let plain = [&agent_folder, &agent_folder.join(id), &folder]
            .into_iter()
            .all(|dir| is_plain(dir, fs::FileType::is_dir))
            && is_plain(&path, fs::FileType::is_file);
        Ok((plain && self.db.has_session(agent, id)?).then_some(path))
    }

    /// Deletes a session's files, and the folder it had as a chat when
    /// that is empty.
    pub fn remove(&self, agent: &str, id: &str) {
        if let Some(folder) = self.folder(agent, id) {
            let _ = fs::remove_dir_all(folder.parent().unwrap_or(&folder));
        }
        if let Err(error) = self.sweep_chats() {
            tracing::warn!("removing the empty folders of chats failed: {error}");
        }
    }

    /// Removes the folders of chats that are empty and that no session or
    /// running agent works in. One that holds a file stays: what an agent
    /// made in a chat is the person's.
    fn sweep_chats(&self) -> Result<(), Error> {
        for chat in fs::read_dir(&self.chats).into_iter().flatten().flatten() {
            let folder = chat.path();
            // a link is no folder Pinrail made
            let plain = chat.file_type().is_ok_and(|t| t.is_dir());
            let empty =
                plain && fs::read_dir(&folder).is_ok_and(|mut inside| inside.next().is_none());
            if empty && !self.db.uses_folder(&folder.to_string_lossy())? {
                // which refuses a folder that is not empty
                let _ = fs::remove_dir(&folder);
            }
        }
        Ok(())
    }

    /// Deletes the files of the sessions the core no longer knows, however
    /// they went. Returns how many sessions' files it deleted.
    pub fn sweep(&self) -> Result<usize, Error> {
        let mut deleted = 0;
        // a link is never followed, so that nothing outside is deleted
        let folders = |entry: &fs::DirEntry| entry.file_type().is_ok_and(|t| t.is_dir());
        self.sweep_chats()?;
        let Ok(agents) = fs::read_dir(&self.root) else {
            return Ok(deleted);
        };
        for agent in agents.flatten().filter(folders) {
            if agent.file_name() == STAGED {
                deleted += sweep_drafts(&agent.path());
                continue;
            }
            let Ok(sessions) = fs::read_dir(agent.path()) else {
                continue;
            };
            let agent_name = agent.file_name().to_string_lossy().into_owned();
            for session in sessions.flatten().filter(folders) {
                let id = session.file_name().to_string_lossy().into_owned();
                if !self.db.has_session(&agent_name, &id)? {
                    let _ = fs::remove_dir_all(session.path());
                    deleted += 1;
                }
            }
            // an agent's folder with no session left
            let _ = fs::remove_dir(agent.path());
        }
        Ok(deleted)
    }
}

/// The folder, under the root, of the files attached to sessions not
/// started yet: one folder for each draft.
const STAGED: &str = ".staged";

/// How long the files of a draft never started are kept.
const DRAFT_FOR: std::time::Duration = std::time::Duration::from_secs(24 * 60 * 60);

/// The folder of a draft's staged files, `None` when `draft` could not be
/// a folder's name.
fn staged_folder(root: &Path, draft: &str) -> Option<PathBuf> {
    segment(draft).then(|| root.join(STAGED).join(draft))
}

/// Deletes the drafts not changed for [`DRAFT_FOR`]. Returns how many.
fn sweep_drafts(folder: &Path) -> usize {
    let Ok(drafts) = fs::read_dir(folder) else {
        return 0;
    };
    let mut deleted = 0;
    for draft in drafts.flatten() {
        let old = draft
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|at| at.elapsed().ok())
            .is_some_and(|age| age > DRAFT_FOR);
        if old && draft.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = fs::remove_dir_all(draft.path());
            deleted += 1;
        }
    }
    deleted
}

/// Moves the files `names` of `draft`, staged under `root` with
/// [`SessionFiles::stage`], into `folder`, the folder of a session's files,
/// and returns their paths there. Refuses, moving nothing, when one of
/// them was not staged. The draft's other files are deleted.
pub fn take_staged(
    root: &Path,
    draft: &str,
    names: &[String],
    folder: &Path,
) -> Result<Vec<PathBuf>, Error> {
    let staged = staged_folder(root, draft)
        .ok_or_else(|| Error::invalid("files", "the draft's id is not one"))?;
    for name in names {
        if file_name(name) != *name || !is_plain(&staged.join(name), fs::FileType::is_file) {
            return Err(Error::invalid(
                "files",
                format!("{name} is not attached any more; attach it again"),
            ));
        }
    }
    fs::create_dir_all(folder)?;
    let mut moved = Vec::with_capacity(names.len());
    for name in names {
        let to = folder.join(name);
        fs::rename(staged.join(name), &to)?;
        moved.push(to);
    }
    let _ = fs::remove_dir_all(&staged);
    Ok(moved)
}

/// Creates a file named after `name` in `folder`, under a name no other
/// file there has.
fn create(folder: &Path, name: &str) -> Result<Saving, Error> {
    fs::create_dir_all(folder)?;
    let name = file_name(name);
    let (stem, ext) = split(&name);
    for n in 1.. {
        let candidate = if n == 1 {
            name.clone()
        } else {
            let suffix = format!("-{n}{ext}");
            format!("{}{suffix}", cut(stem, NAME_MAX - suffix.len()))
        };
        let path = folder.join(&candidate);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => {
                return Ok(Saving {
                    path,
                    file: Some(file),
                    written: 0,
                });
            }
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        }
    }
    unreachable!("some name is free")
}

/// Whether `path` is there, is not a link, and is of the kind `kind` checks.
fn is_plain(path: &Path, kind: fn(&fs::FileType) -> bool) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| kind(&m.file_type()))
}

impl Saving {
    /// Adds bytes. `false` once the file passes [`MAX_BYTES`]: it is then
    /// not kept.
    pub fn write(&mut self, bytes: &[u8]) -> Result<bool, Error> {
        self.written += bytes.len() as u64;
        if self.written > MAX_BYTES {
            return Ok(false);
        }
        let file = self.file.as_mut().expect("written before it is finished");
        file.write_all(bytes)?;
        Ok(true)
    }

    /// The saved file's path.
    pub fn finish(mut self) -> Result<PathBuf, Error> {
        let file = self.file.take().expect("finished once");
        file.sync_all()?;
        Ok(self.path.clone())
    }
}

impl Drop for Saving {
    /// A file not finished, whatever stopped it, is not kept.
    fn drop(&mut self) {
        if self.file.take().is_some() {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// Whether a name can be one folder: not empty, not hidden, and no
/// separators or other characters a path treats specially.
fn segment(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && !name.starts_with('.')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
}

/// A name a file can have, from the one it came with: no folders, no
/// spaces or brackets, not hidden, at most [`NAME_MAX`] bytes, as the
/// window names attachments (`lib/attach.ts`). And one every system can
/// hold: none of what Windows refuses (`: " | ? *`), no dot at the end,
/// which Windows drops, and not a device's name, such as `CON`.
fn file_name(name: &str) -> String {
    // only the last part of a path
    let name = name.rsplit(['/', '\\']).next().unwrap_or("");
    let mut cleaned = String::new();
    let mut dash = false;
    for c in name.chars().filter(|c| !c.is_control()) {
        if c.is_whitespace()
            || matches!(
                c,
                '(' | ')' | '[' | ']' | '<' | '>' | ':' | '"' | '|' | '?' | '*'
            )
        {
            if !dash {
                cleaned.push('-');
                dash = true;
            }
        } else {
            cleaned.push(c);
            dash = false;
        }
    }
    let cleaned = cleaned.trim_start_matches(['.', '-']).trim_end_matches('.');
    let (stem, ext) = split(cleaned);
    // a device's name is told from what comes before the first dot, which
    // the cut leaves as it is; room is kept for what goes before it
    let prefix = if device(stem) { "file-" } else { "" };
    let mut stem = cut(stem, NAME_MAX.saturating_sub(prefix.len() + ext.len()));
    if ext.is_empty() {
        // the cut may end at a dot, which would be the name's last
        stem = stem.trim_end_matches('.');
    }
    if stem.is_empty() {
        format!("file{ext}")
    } else {
        format!("{prefix}{stem}{ext}")
    }
}

/// Whether a name's stem is a device's on Windows, with any extension:
/// `con`, `nul` and the like, and `com` or `lpt` with one digit, which may
/// be one of the superscripts ¹ ² ³.
fn device(stem: &str) -> bool {
    let base = stem.split('.').next().unwrap_or(stem).to_ascii_lowercase();
    if matches!(
        base.as_str(),
        "con" | "prn" | "aux" | "nul" | "conin$" | "conout$"
    ) {
        return true;
    }
    let Some(number) = base
        .strip_prefix("com")
        .or_else(|| base.strip_prefix("lpt"))
    else {
        return false;
    };
    let mut digits = number.chars();
    matches!(
        (digits.next(), digits.next()),
        (Some('0'..='9' | '\u{b9}' | '\u{b2}' | '\u{b3}'), None)
    )
}

/// A name's stem and extension. What follows the last dot is no extension
/// when it is longer than 20 characters.
fn split(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(dot) if dot > 0 && name.len() - dot <= 21 => name.split_at(dot),
        _ => (name, ""),
    }
}

/// The longest start of `text` of at most `max` bytes that ends on a
/// character's boundary.
fn cut(text: &str, max: usize) -> &str {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// The folder of every session's files, under the data directory.
pub fn root(data_dir: &Path) -> PathBuf {
    data_dir.join("sessions")
}

/// The folder, under the data directory, of the chats' own folders: each
/// chat works in one named by its session's id.
pub fn chats(data_dir: &Path) -> PathBuf {
    data_dir.join("chats")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_windows_cannot_hold_is_made_one_it_can() {
        // a stream on NTFS, and what Windows refuses in a name
        assert_eq!(
            file_name("Screenshot 12:30:00.png"),
            "Screenshot-12-30-00.png"
        );
        assert_eq!(file_name("notes.txt:ads"), "notes.txt-ads");
        assert_eq!(file_name("a|b?c*d\"e.txt"), "a-b-c-d-e.txt");
        // a trailing dot Windows would drop, and a device's name
        assert_eq!(file_name("report."), "report");
        assert_eq!(file_name("CON.txt"), "file-CON.txt");
        assert_eq!(file_name("nul"), "file-nul");
        assert_eq!(file_name("com1.log"), "file-com1.log");
        assert_eq!(file_name("console.txt"), "console.txt");
    }

    #[test]
    fn a_name_loses_its_folders_spaces_and_leading_dots() {
        assert_eq!(file_name("../a b/c (1).png"), "c-1-.png");
        assert_eq!(file_name(".env"), "env");
        assert_eq!(file_name("Screen Shot  2026.png"), "Screen-Shot-2026.png");
        assert_eq!(file_name("..."), "file");
        assert_eq!(file_name(&format!("{}.png", "é".repeat(100))).len(), 120);
    }

    /// A cleaned name is one the cleaning leaves alone and that fits, which
    /// is what [`SessionFiles::file`] asks of a saved file's name.
    fn holds(name: &str) -> String {
        let out = file_name(name);
        assert_eq!(file_name(&out), out, "cleaning {name:?} again");
        assert!(out.len() <= NAME_MAX, "{out:?} is {} bytes", out.len());
        assert!(!out.ends_with('.'), "{out:?} ends with a dot");
        out
    }

    #[test]
    fn a_long_name_of_a_device_still_fits() {
        // an extension too long to be one, so the whole name is the stem
        let out = holds(&format!("CON.{}", "a".repeat(120)));
        assert!(out.starts_with("file-CON."));
        let out = holds(&format!("{}.txt", "nul.".repeat(40)));
        assert!(out.starts_with("file-nul.") && out.ends_with(".txt"));
        assert_eq!(holds(&format!("aux.{}", "b".repeat(111))).len(), 120);
    }

    #[test]
    fn a_name_cut_at_a_dot_does_not_end_with_it() {
        let out = holds(&format!("{}.{}", "a".repeat(119), "b".repeat(25)));
        assert_eq!(out, "a".repeat(119));
        let out = holds(&format!("{}...{}", "a".repeat(118), "b".repeat(25)));
        assert_eq!(out, "a".repeat(118));
        // with an extension the dot is inside the name, and stays
        holds(&format!("{}.{}.png", "a".repeat(115), "b".repeat(25)));
    }

    #[test]
    fn a_device_numbered_in_superscript_is_one_too() {
        for name in ["com\u{b9}", "COM\u{b2}.txt", "lpt\u{b3}.log", "Lpt\u{b9}"] {
            assert_eq!(holds(name), format!("file-{name}"));
        }
        assert_eq!(holds("com\u{2074}.txt"), "com\u{2074}.txt");
        assert_eq!(holds("com12.txt"), "com12.txt");
        assert_eq!(holds("lpt.txt"), "lpt.txt");
        assert_eq!(holds("lpt0"), "file-lpt0");
    }

    #[test]
    fn a_session_folder_is_one_plain_segment() {
        assert!(segment("claude-code"));
        assert!(segment("5f0c1a2b-3c4d"));
        assert!(!segment(".."));
        assert!(!segment("a/b"));
        assert!(!segment(""));
    }
}
