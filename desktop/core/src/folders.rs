//! The folders agents work in, as the Start an agent dialog offers them:
//! the recent ones, with their repository and the branch checked out now,
//! and the ones the agents worked in before Pinrail saw them.

use std::path::Path;

use pinrail_runtime::checkout::{branch, folder_state};

use serde_json::{Value, json};

use crate::db::Db;

/// How many recent folders the dialog offers.
pub const RECENT: usize = 20;
/// How many more it offers from the agents' own history.
pub const SUGGESTED: usize = 8;

/// The recent folders, most recently used first: each with the repository
/// its sessions named, the branch checked out in it now, and whether it
/// still exists. After the ones Pinrail has seen come the ones the agents
/// under `history`, the person's home folder, worked in without it, which
/// are still there; each of those names its agent. Temporary folders
/// outside the home folder and the worktrees agents make for themselves
/// are left out.
pub fn recent(db: &Db, history: Option<&Path>) -> rusqlite::Result<Vec<Value>> {
    let mut folders: Vec<Value> = db
        .recent_folders(crate::runtime::LOCAL, RECENT)?
        .into_iter()
        // a temporary folder is no project's, unless the home folder is in
        // one, as a test's is
        .filter(|(folder, _, _)| {
            let path = Path::new(folder);
            !(crate::agent_history::is_scratch(path)
                && history.is_some_and(|home| !crate::agent_history::under(path, home)))
                // nor is a worktree an agent made for itself
                && !crate::agent_history::is_agent_worktree(path)
        })
        .map(|(folder, repo, used_at)| {
            let state = folder_state(Path::new(&folder));
            // a folder outside any checkout is no repository's, whatever a
            // session reported from it; one that is gone keeps its record
            let repo = if state.exists && !state.in_checkout {
                None
            } else {
                repo
            };
            json!({
                "folder": folder,
                "repo": repo,
                "branch": state.branch,
                "exists": state.exists,
                "used_at": used_at,
                "agent": null,
            })
        })
        .collect();
    let suggested = history
        .map(|home| crate::agent_history::recent_folders(home, SUGGESTED))
        .unwrap_or_default();
    for used in suggested {
        let path = Path::new(&used.folder);
        if folders.iter().any(|seen| {
            seen["folder"]
                .as_str()
                .is_some_and(|seen| crate::agent_history::same_folder(Path::new(seen), path))
        }) {
            continue;
        }
        folders.push(json!({
            "folder": used.folder,
            "repo": null,
            "branch": branch(Path::new(&used.folder)),
            "exists": true,
            "used_at": crate::reviews::iso(used.used_at),
            "agent": used.agent,
        }));
    }
    // every time is written the same way, so they sort as text
    folders.sort_by(|a, b| b["used_at"].as_str().cmp(&a["used_at"].as_str()));
    Ok(folders)
}

/// The recent folders on a server, most recently used first, with what
/// the server's host read of each: `states`, as its `machine.folder_states`
/// answers, in the order of `used`.
pub fn on_server(used: Vec<(String, Option<String>, String)>, states: &Value) -> Vec<Value> {
    used.into_iter()
        .enumerate()
        .map(|(i, (folder, repo, used_at))| {
            let state = &states[i];
            let exists = state["exists"].as_bool().unwrap_or(false);
            let in_checkout = state["in_checkout"].as_bool().unwrap_or(false);
            json!({
                "folder": folder,
                // as on this computer, a folder outside any checkout is no
                // repository's
                "repo": if exists && !in_checkout { None } else { repo },
                "branch": state["branch"],
                "exists": exists,
                "used_at": used_at,
                "agent": null,
            })
        })
        .collect()
}
