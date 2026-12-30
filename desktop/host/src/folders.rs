//! The folders on this machine, as the New session page browses them for a
//! session on a server: the subfolders of a folder, and the state of the
//! folders agents worked in, each read in one call.

use std::path::{Path, PathBuf};

use pinrail_runtime::checkout::folder_state;
use serde_json::{Value, json};

/// The most subfolders one listing returns.
const LISTED: usize = 500;

/// `path` with a leading `~` read as the home folder; an empty path is the
/// home folder itself. On Windows, `~\` leads a path too.
pub fn expand(path: &str, home: &Path) -> PathBuf {
    match path.trim() {
        "" | "~" => home.to_path_buf(),
        path => match path
            .strip_prefix("~/")
            .or_else(|| path.strip_prefix(r"~\").filter(|_| cfg!(windows)))
        {
            Some(rest) => home.join(rest),
            None => PathBuf::from(path),
        },
    }
}

/// The folder at `path`, its parent and its subfolders by name, sorted,
/// without the hidden ones. On Windows, `\` or `/` lists the drives, each
/// as its root, such as `C:\`, under the path `""`, and a drive's root
/// has `\` as its parent.
pub fn list(path: &str, home: &Path) -> Result<Value, String> {
    #[cfg(windows)]
    if matches!(path.trim(), r"\" | "/") {
        return Ok(json!({ "path": "", "parent": null, "folders": drives() }));
    }
    let folder = expand(path, home);
    if !folder.is_absolute() {
        return Err(format!("{path} is not a path from the root"));
    }
    let entries = std::fs::read_dir(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    let mut folders: Vec<String> = entries
        .flatten()
        .filter(|entry| entry.path().is_dir() && !hidden(entry))
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.'))
        .collect();
    folders.sort_by_key(|name| name.to_lowercase());
    folders.truncate(LISTED);
    let parent = match folder.parent() {
        Some(parent) => json!(parent),
        None if cfg!(windows) => json!(r"\"),
        None => Value::Null,
    };
    Ok(json!({
        "path": folder,
        "parent": parent,
        "folders": folders,
    }))
}

/// Whether Windows hides the folder `entry`: one with the hidden or the
/// system attribute, such as `AppData`. Unix hides a name with a leading
/// dot, which [`list`] leaves out on every system.
#[cfg(windows)]
fn hidden(entry: &std::fs::DirEntry) -> bool {
    use std::os::windows::fs::MetadataExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_SYSTEM};
    entry
        .metadata()
        .is_ok_and(|m| m.file_attributes() & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_SYSTEM) != 0)
}

#[cfg(not(windows))]
fn hidden(_entry: &std::fs::DirEntry) -> bool {
    false
}

/// The roots of the drives Windows has, such as `C:\`.
#[cfg(windows)]
#[allow(unsafe_code)]
fn drives() -> Vec<String> {
    use windows_sys::Win32::Storage::FileSystem::GetLogicalDrives;
    // SAFETY: takes nothing and returns a bit for each drive letter.
    let mask = unsafe { GetLogicalDrives() };
    (b'A'..=b'Z')
        .filter(|letter| mask & (1 << (letter - b'A')) != 0)
        .map(|letter| format!(r"{}:\", letter as char))
        .collect()
}

/// Whether each of `folders` exists, is in a checkout, and the branch
/// checked out there.
pub fn states(folders: &[String]) -> Value {
    folders
        .iter()
        .map(|folder| {
            let state = folder_state(Path::new(folder));
            json!({
                "folder": folder,
                "exists": state.exists,
                "in_checkout": state.in_checkout,
                "branch": state.branch,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_listing_names_the_visible_subfolders_in_order() {
        let home = tempfile::tempdir().unwrap();
        for folder in ["code", "Apps", ".cache"] {
            std::fs::create_dir(home.path().join(folder)).unwrap();
        }
        std::fs::write(home.path().join("notes.txt"), "").unwrap();
        let listing = list("~", home.path()).unwrap();
        assert_eq!(listing["folders"], json!(["Apps", "code"]));
        assert_eq!(listing["path"], json!(home.path()));
        let inside = list("~/code", home.path()).unwrap();
        assert_eq!(inside["parent"], json!(home.path()));
        assert!(list("code", home.path()).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn a_windows_listing_reads_a_path_with_backslashes_from_the_home_folder() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(home.path().join(r"code\api")).unwrap();
        let inside = list(r"~\code", home.path()).unwrap();
        assert_eq!(inside["folders"], json!(["api"]));
    }

    #[cfg(windows)]
    #[test]
    fn a_windows_listing_leaves_out_hidden_and_system_folders() {
        let home = tempfile::tempdir().unwrap();
        for folder in ["code", "AppData", "System"] {
            std::fs::create_dir(home.path().join(folder)).unwrap();
        }
        let hide = |name: &str, flag: &str| {
            let status = std::process::Command::new("attrib")
                .arg(flag)
                .arg(home.path().join(name))
                .status()
                .unwrap();
            assert!(status.success());
        };
        hide("AppData", "+h");
        hide("System", "+s");
        assert_eq!(list("~", home.path()).unwrap()["folders"], json!(["code"]));
    }

    /// The drives are the roots above every folder on Windows.
    #[cfg(windows)]
    #[test]
    fn a_windows_listing_of_the_root_names_the_drives() {
        let home = tempfile::tempdir().unwrap();
        for root in [r"\", "/"] {
            let listing = list(root, home.path()).unwrap();
            assert_eq!(listing["path"], json!(""), "{listing}");
            let drives = listing["folders"].as_array().unwrap();
            assert!(drives.contains(&json!(r"C:\")), "{listing}");
        }
        let drive = list(r"C:\", home.path()).unwrap();
        assert_eq!(drive["parent"], json!(r"\"));
    }

    #[test]
    fn the_state_of_a_folder_says_whether_it_exists() {
        let home = tempfile::tempdir().unwrap();
        let there = home.path().to_string_lossy().into_owned();
        let gone = home.path().join("gone").to_string_lossy().into_owned();
        let states = states(&[there.clone(), gone]);
        assert_eq!(states[0]["exists"], true);
        assert_eq!(states[0]["folder"], there);
        assert_eq!(states[1]["exists"], false);
    }
}
