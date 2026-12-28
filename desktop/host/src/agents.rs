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

use crate::environment::find_program;
use crate::probe::Vars;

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

/// The agents Pinrail knows, found under `home` or not, with the state of
/// their connection against the skill whose SHA-256 is `sha`.
pub fn status(home: &Path, vars: &Vars, sha: &str) -> Result<Value, String> {
    with_machine(home, vars, |machine| {
        serde_json::to_value(machine.status(sha, &|_| Vec::new())).map_err(|e| e.to_string())
    })
}

/// Held while an agent's skill and hooks are written or removed: a server
/// just added sets its agents up, and the person may connect one meanwhile.
static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn writing() -> std::sync::MutexGuard<'static, ()> {
    WRITING.lock().unwrap_or_else(|e| e.into_inner())
}

/// Connects the agent `id`, or brings its connection up to date, then
/// reports as [`status`].
pub fn connect(home: &Path, vars: &Vars, id: &str, skill: &Skill) -> Result<Value, String> {
    let _writing = writing();
    with_machine(home, vars, |machine| machine.connect(id, &skill.files()))?;
    status(home, vars, &skill.sha)
}

/// Removes what connecting the agent `id` wrote, then reports as
/// [`status`] against `sha`.
pub fn disconnect(home: &Path, vars: &Vars, id: &str, sha: &str) -> Result<Value, String> {
    let _writing = writing();
    with_machine(home, vars, |machine| machine.disconnect(id))?;
    status(home, vars, sha)
}

/// Brings the skill of every connected agent up to date, and returns the
/// names of the agents it updated.
pub fn update(home: &Path, vars: &Vars, skill: &Skill) -> Result<Value, String> {
    let _writing = writing();
    with_machine(home, vars, |machine| {
        let mut updated = machine.update_outdated(&skill.files());
        for name in machine.refresh_plugins(&skill.files(), &skill.base) {
            if !updated.contains(&name) {
                updated.push(name);
            }
        }
        Ok(json!({ "updated": updated }))
    })
}

/// Runs `f` with this machine's agents, under the home folder `home`.
/// `vars` is the environment that the host starts agents from: an agent is
/// found by its program on the `PATH` there, and by its folder where a
/// variable there moved it.
fn with_machine<T>(
    home: &Path,
    vars: &Vars,
    f: impl FnOnce(&Machine) -> Result<T, String>,
) -> Result<T, String> {
    // Windows takes names without regard to case: its own is `Path`
    let env = |key: &str| {
        vars.iter()
            .find(|(k, _)| k == key || cfg!(windows) && k.eq_ignore_ascii_case(key))
            .map(|(_, value)| value.clone())
    };
    let path = env("PATH");
    let has_program =
        |name: &str| find_program(name, path.as_deref()).is_some_and(|found| found.is_file());
    let shell = |line: &str| in_agents_environment(home, vars, line);
    f(&Machine {
        home,
        env: &env,
        has_program: &has_program,
        shell: &shell,
    })
}

/// The user's home folder, where the agents keep their settings.
pub fn home() -> Option<PathBuf> {
    home_from(std::env::var_os("HOME"), std::env::var_os("USERPROFILE"))
}

/// The home folder: `home`, from `HOME`, when it is an absolute path, or
/// else `profile`, from `USERPROFILE`. Git Bash sets `HOME` to a path of
/// its own on Windows, such as `/c/Users/dev`, which no Windows program
/// reads.
fn home_from(
    home: Option<std::ffi::OsString>,
    profile: Option<std::ffi::OsString>,
) -> Option<PathBuf> {
    [home, profile]
        .into_iter()
        .flatten()
        .map(PathBuf::from)
        .find(|home| home.is_absolute())
}

/// A command that runs `line` from the home folder, in the environment
/// agents start from, so that it finds the programs found there.
fn in_agents_environment(home: &Path, vars: &Vars, line: &str) -> Command {
    #[cfg(not(windows))]
    let mut command = {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", &format!("exec {line}")]);
        command
    };
    #[cfg(windows)]
    let mut command = {
        let mut command = Command::new("cmd");
        command.args(["/C", line]);
        command
    };
    command
        .env_clear()
        .envs(vars.iter().map(|(k, v)| (k, v)))
        .current_dir(home);
    command
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Git Bash, an SSH server's shell on some Windows servers, sets `HOME`
    /// to a path of its own, such as `/c/Users/dev`.
    #[cfg(windows)]
    #[test]
    fn the_home_folder_is_the_profile_when_home_is_a_git_bash_path() {
        let found = home_from(Some("/c/Users/dev".into()), Some(r"C:\Users\dev".into()));
        assert_eq!(found, Some(PathBuf::from(r"C:\Users\dev")));
        let found = home_from(Some(r"D:\home".into()), Some(r"C:\Users\dev".into()));
        assert_eq!(found, Some(PathBuf::from(r"D:\home")));
    }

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

    /// A skill as the app sends it, with `sha` in its front matter.
    fn skill(sha: &str) -> Skill {
        let text = format!(
            "---\nname: pinrail\nmetadata:\n  managed-by: Pinrail\n  sha: {sha}\n---\nUse Pinrail.\n"
        );
        Skill::from_params(&json!({
            "files": [
                {"path": "SKILL.md", "data": BASE64.encode(text)},
                {"path": "references/building.md", "data": BASE64.encode("# Building\n")},
            ],
            "sha": sha,
            "base": sha,
        }))
        .unwrap()
    }

    fn state_of(listing: &Value, id: &str) -> String {
        listing
            .as_array()
            .unwrap()
            .iter()
            .find(|agent| agent["id"] == id)
            .map(|agent| agent["state"].as_str().unwrap().to_string())
            .unwrap()
    }

    #[test]
    fn connecting_an_agent_writes_its_skill_and_hooks_and_disconnecting_removes_them() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(home.path().join(".claude")).unwrap();
        let listed = status(home.path(), &Vars::new(), "abc").unwrap();
        assert_eq!(state_of(&listed, "claude-code"), "absent");

        let connected = connect(home.path(), &Vars::new(), "claude-code", &skill("abc")).unwrap();
        assert_eq!(state_of(&connected, "claude-code"), "connected");
        let written = home.path().join(".claude/skills/pinrail");
        assert!(written.join("SKILL.md").is_file());
        assert!(written.join("references/building.md").is_file());
        let settings = std::fs::read_to_string(home.path().join(".claude/settings.json")).unwrap();
        assert!(
            settings.contains("hook claude-code session-start"),
            "{settings}"
        );

        // a newer skill makes it outdated, and updating rewrites it
        assert_eq!(
            state_of(
                &status(home.path(), &Vars::new(), "def").unwrap(),
                "claude-code"
            ),
            "outdated"
        );
        let updated = update(home.path(), &Vars::new(), &skill("def")).unwrap();
        assert_eq!(updated["updated"], json!(["Claude Code"]));
        assert_eq!(
            state_of(
                &status(home.path(), &Vars::new(), "def").unwrap(),
                "claude-code"
            ),
            "connected"
        );

        let gone = disconnect(home.path(), &Vars::new(), "claude-code", "def").unwrap();
        assert_eq!(state_of(&gone, "claude-code"), "absent");
        assert!(!written.join("SKILL.md").exists());
    }

    #[test]
    fn an_agent_connected_twice_at_once_is_connected() {
        let home = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(home.path().join(".claude")).unwrap();
        for round in 0..20 {
            let sha = format!("sha{round}");
            std::thread::scope(|scope| {
                let connecting: Vec<_> = (0..4)
                    .map(|_| {
                        scope.spawn(|| {
                            connect(home.path(), &Vars::new(), "claude-code", &skill(&sha))
                        })
                    })
                    .collect();
                for connected in connecting {
                    let connected = connected.join().unwrap().unwrap();
                    assert_eq!(state_of(&connected, "claude-code"), "connected");
                }
            });
        }
    }
}
