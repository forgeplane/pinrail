//! The folders on this machine, as the New session page browses them for a
//! session on a server: the subfolders of a folder, and the state of the
//! folders agents worked in, each read in one call.

use std::path::{Path, PathBuf};

use pinrail_runtime::checkout::folder_state;
use serde_json::{Value, json};

/// The most subfolders one listing returns.
const LISTED: usize = 500;

/// `path` with a leading `~` read as the home folder; an empty path is the
/// home folder itself.
fn expand(path: &str, home: &Path) -> PathBuf {
    match path.trim() {
        "" | "~" => home.to_path_buf(),
        path => match path.strip_prefix("~/") {
            Some(rest) => home.join(rest),
            None => PathBuf::from(path),
        },
    }
}

/// The folder at `path`, its parent and its subfolders by name, sorted,
/// without the hidden ones.
pub fn list(path: &str, home: &Path) -> Result<Value, String> {
    let folder = expand(path, home);
    if !folder.is_absolute() {
        return Err(format!("{path} is not a path from the root"));
    }
    let entries = std::fs::read_dir(&folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    let mut folders: Vec<String> = entries
        .flatten()
        .filter(|entry| entry.path().is_dir())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| !name.starts_with('.'))
        .collect();
    folders.sort_by_key(|name| name.to_lowercase());
    folders.truncate(LISTED);
    Ok(json!({
        "path": folder,
        "parent": folder.parent(),
        "folders": folders,
    }))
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
