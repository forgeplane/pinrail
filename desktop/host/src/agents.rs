//! The agents on this machine, and what connecting one to Pinrail writes:
//! the `pinrail` skill and the hooks that report its status. On a server
//! the core sends the skill's files, and the host writes them with the same
//! rules as the app on the person's computer: only a skill marked
//! `managed-by: Pinrail` is replaced, and the person's own hooks stay.

use std::path::{Path, PathBuf};
use std::process::Command;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use pinrail_runtime::connection::SkillFiles;
use pinrail_runtime::setup::Machine;
use serde_json::{Value, json};

/// The skill the core sent: its files, the SHA-256 that names them, and
/// the SHA-256 of the app's own files.
pub struct Skill {
    files: Vec<(String, Vec<u8>)>,
    sha: String,
    base: String,
}

impl Skill {
    /// The skill in `params`: `files`, each `{path, data}` with the data in
    /// base64, `sha` and `base`. A path must stay below the skill's folder.
    pub fn from_params(params: &Value) -> Result<Skill, String> {
        let mut files = Vec::new();
        for file in params["files"].as_array().into_iter().flatten() {
            let path = file["path"].as_str().unwrap_or_default();
            if path.is_empty()
                || path.starts_with('/')
                || path
                    .split(['/', '\\'])
                    .any(|part| part.is_empty() || part == ".." || part.contains(':'))
            {
                return Err(format!("{path:?} is not a path below the skill's folder"));
            }
            let data = BASE64
                .decode(file["data"].as_str().unwrap_or_default())
                .map_err(|_| format!("the data of {path} is not base64"))?;
            files.push((path.to_string(), data));
        }
        if files.is_empty() {
            return Err("the skill has no files".into());
        }
        let text = |key: &str| params[key].as_str().unwrap_or_default().to_string();
        Ok(Skill {
            files,
            sha: text("sha"),
            base: text("base"),
        })
    }

    fn files(&self) -> SkillFiles<'_> {
        SkillFiles {
            files: &self.files,
            sha: &self.sha,
        }
    }
}

/// The agents Pinrail knows, found here or not, with the state of their
/// connection against the skill whose SHA-256 is `sha`.
pub fn status(sha: &str) -> Result<Value, String> {
    with_machine(|machine| {
        serde_json::to_value(machine.status(sha, &|_| Vec::new())).map_err(|e| e.to_string())
    })
}

/// Connects the agent `id`, or brings its connection up to date, then
/// reports as [`status`].
pub fn connect(id: &str, skill: &Skill) -> Result<Value, String> {
    with_machine(|machine| machine.connect(id, &skill.files()))?;
    status(&skill.sha)
}

/// Removes what connecting the agent `id` wrote, then reports as
/// [`status`] against `sha`.
pub fn disconnect(id: &str, sha: &str) -> Result<Value, String> {
    with_machine(|machine| machine.disconnect(id))?;
    status(sha)
}

/// Brings the skill of every connected agent up to date, and returns the
/// names of the agents it updated.
pub fn update(skill: &Skill) -> Result<Value, String> {
    with_machine(|machine| {
        let mut updated = machine.update_outdated(&skill.files());
        for name in machine.refresh_plugins(&skill.files(), &skill.base) {
            if !updated.contains(&name) {
                updated.push(name);
            }
        }
        Ok(json!({ "updated": updated }))
    })
}

/// Runs `f` with this machine's agents, under the home folder.
fn with_machine<T>(f: impl FnOnce(&Machine) -> Result<T, String>) -> Result<T, String> {
    let home = home().ok_or("the home folder is not known")?;
    let env = |key: &str| std::env::var(key).ok();
    let shell = |line: &str| in_login_shell(&home, line);
    f(&Machine {
        home: &home,
        env: &env,
        shell: &shell,
    })
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .filter(|home| home.is_absolute())
}

/// A command that runs `line` in the user's login shell, from the home
/// folder, so that it finds the programs a terminal finds.
fn in_login_shell(home: &Path, line: &str) -> Command {
    #[cfg(not(windows))]
    let mut command = {
        let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".into());
        let mut command = Command::new(shell);
        command.args(["-l", "-c", &format!("exec {line}")]);
        command
    };
    #[cfg(windows)]
    let mut command = {
        let mut command = Command::new("cmd");
        command.args(["/C", line]);
        command
    };
    command.current_dir(home);
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_skill_file_must_stay_below_the_skill_s_folder() {
        let skill = |path: &str| {
            Skill::from_params(
                &json!({"files": [{"path": path, "data": BASE64.encode("x")}],
                                       "sha": "s", "base": "b"}),
            )
        };
        assert!(skill("SKILL.md").is_ok());
        assert!(skill("plugins/list/SKILL.md").is_ok());
        for bad in [
            "",
            "/etc/passwd",
            "../settings.json",
            "a//b",
            "c:x",
            "a\\..\\b",
        ] {
            assert!(skill(bad).is_err(), "{bad:?}");
        }
    }
}
