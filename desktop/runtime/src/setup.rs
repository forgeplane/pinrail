//! The agents on one machine that take the `pinrail` skill: what Settings
//! shows of each, and connecting, updating and disconnecting them. The app
//! runs it for this computer, with the skill's files it builds, and a host
//! can run the same for its machine with the files the core sends.

use std::path::Path;

use serde::Serialize;

use crate::Agent;
use crate::agent::Env;
use crate::connection::{Shell, SkillFiles, SkillState, front_matter_value};

/// A machine's agents: the home folder they keep their configuration
/// under, the environment that can move it, such as `XDG_CONFIG_HOME`,
/// whether a program is installed there, and how to run a command as the
/// person's shell would.
pub struct Machine<'a> {
    pub home: &'a Path,
    pub env: Env<'a>,
    pub has_program: &'a dyn Fn(&str) -> bool,
    pub shell: Shell<'a>,
}

/// One agent, as Settings shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct AgentStatus {
    pub id: &'static str,
    pub name: &'static str,
    /// its configuration folder or its program is there
    pub found: bool,
    /// where the skill goes
    pub skill: String,
    /// the connection as a whole: the skill, and the hooks, extension or
    /// plugin for an agent whose status Pinrail reports
    pub state: State,
    /// the skill alone, which is `theirs` when the person's own is kept
    pub skill_state: State,
    /// the other agents whose skill folders this one also reads
    pub also_reads: Vec<&'static str>,
    /// What connecting installs for the agent's status, for an agent
    /// Pinrail can report the status of
    pub integration: Option<Integration>,
    /// Pinrail can start the agent, so the person's arguments for it apply
    pub starts: bool,
    /// the flag of the person's arguments that turns the agent's permission
    /// checks off, if one does
    pub skips_checks: Option<String>,
    /// an example of arguments for the agent, from its `--help`
    pub args_example: Option<&'static str>,
}

/// What connecting installs for one agent's status: hooks, an extension
/// or a plugin, the file it goes in, and what the file holds of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Integration {
    pub kind: &'static str,
    pub file: String,
    pub state: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum State {
    /// no `pinrail` skill
    Absent,
    /// the app's skill, as this version writes it
    Connected,
    /// the app's skill, with other contents than this version's
    Outdated,
    /// a `pinrail` skill that is not the app's
    Theirs,
}

impl From<SkillState> for State {
    fn from(state: SkillState) -> State {
        match state {
            SkillState::Absent => State::Absent,
            SkillState::Connected => State::Connected,
            SkillState::Outdated => State::Outdated,
            SkillState::Theirs => State::Theirs,
        }
    }
}

/// Every agent that takes the skill, in the order Settings lists them.
fn agents() -> impl Iterator<Item = &'static dyn Agent> {
    crate::all()
        .iter()
        .filter(|agent| agent.folders.is_some())
        .filter_map(|agent| crate::connector(agent.id))
}

fn find(id: &str) -> Result<&'static dyn Agent, String> {
    agents()
        .find(|agent| agent.spec().id == id)
        .ok_or_else(|| format!("Pinrail does not know an agent called {id}"))
}

impl Machine<'_> {
    /// Whether the agent is installed: its configuration folder is there,
    /// or its program, for an agent that has not run yet. Only the first of
    /// its programs counts, as the others can have names that programs of
    /// other makers share, such as `agent`.
    fn found(&self, agent: &dyn Agent) -> bool {
        agent.found(self.home, self.env)
            || agent
                .spec()
                .binaries
                .first()
                .is_some_and(|name| (self.has_program)(name))
    }

    /// Every agent that takes the skill, found or not, against the skill
    /// whose SHA-256 is `sha`, with what the person's arguments for each,
    /// as `args` gives them, say about its permission checks.
    pub fn status(&self, sha: &str, args: &dyn Fn(&str) -> Vec<String>) -> Vec<AgentStatus> {
        let (home, env) = (self.home, self.env);
        agents()
            .map(|agent| {
                let spec = agent.spec();
                let folders = spec
                    .folders
                    .as_ref()
                    .expect("an agent that takes the skill");
                AgentStatus {
                    id: spec.id,
                    name: spec.label,
                    found: self.found(agent),
                    skill: agent
                        .skill_path(home, env)
                        .map(|p| p.display().to_string())
                        .unwrap_or_default(),
                    state: agent.connection_state(home, env, sha).into(),
                    skill_state: agent.skill_state(home, env, sha).into(),
                    also_reads: folders
                        .also_reads
                        .iter()
                        .filter_map(|id| crate::find(id))
                        .map(|a| a.label)
                        .collect(),
                    integration: agent.integration(home, env).map(|plan| Integration {
                        kind: plan.kind.as_str(),
                        file: plan.file.display().to_string(),
                        state: crate::integration::file_state(&plan).as_str(),
                    }),
                    starts: crate::adapter(spec.id).is_some(),
                    skips_checks: crate::skips_checks(agent, &args(spec.id)).map(str::to_string),
                    args_example: agent.args_example(),
                }
            })
            .collect()
    }

    /// Connects an installed agent, or brings its connection up to date:
    /// the skill, and the hooks, extension or plugin that report its
    /// status. A `pinrail` skill of the person's own is never replaced.
    pub fn connect(&self, id: &str, skill: &SkillFiles) -> Result<(), String> {
        let agent = find(id)?;
        if !self.found(agent) {
            return Err(format!("{} is not installed", agent.spec().label));
        }
        agent.connect(self.home, self.env, skill, self.shell)
    }

    /// Brings every agent's outdated connection up to date, and returns the
    /// names of the agents it updated. An agent whose skill is missing,
    /// current or the person's own is left as it is.
    pub fn update_outdated(&self, skill: &SkillFiles) -> Vec<&'static str> {
        self.status(skill.sha, &|_| Vec::new())
            .into_iter()
            .filter(|a| a.found && a.state == State::Outdated)
            .filter(|a| self.connect(a.id, skill).is_ok())
            .map(|a| a.name)
            .collect()
    }

    /// Rewrites each agent's skill that differs from `skill` only in its
    /// plugins, that is whose front matter names `base` as the SHA-256 of
    /// the app's own files, and returns the names of the agents it
    /// rewrote. A skill an older app wrote is left for the person.
    pub fn refresh_plugins(&self, skill: &SkillFiles, base: &str) -> Vec<&'static str> {
        let (home, env) = (self.home, self.env);
        agents()
            .filter(|agent| self.found(*agent))
            .filter(|agent| {
                agent.skill_state(home, env, skill.sha) == SkillState::Outdated
                    && agent
                        .skill_path(home, env)
                        .and_then(|path| std::fs::read_to_string(path).ok())
                        .is_some_and(|text| front_matter_value(&text, "base") == Some(base))
            })
            .filter(|agent| agent.connect(home, env, skill, self.shell).is_ok())
            .map(|agent| agent.spec().label)
            .collect()
    }

    /// Removes what connecting an agent added: the skill, its folder when
    /// nothing else is in it, and Pinrail's hooks, extension or plugin. A
    /// skill of the person's own stays, and so does a file Pinrail cannot
    /// read.
    pub fn disconnect(&self, id: &str) -> Result<(), String> {
        find(id)?.disconnect(self.home, self.env, self.shell)
    }
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::{Machine, State};
    use crate::connection::SkillFiles;
    use crate::connection::testing::{env, home_with, no_shell};

    /// A skill as the app writes it, with `sha` and `base` in its front
    /// matter.
    fn skill(sha: &str, base: &str) -> Vec<(String, Vec<u8>)> {
        vec![(
            "SKILL.md".to_string(),
            format!(
                "---\nname: pinrail\nmetadata:\n  managed-by: Pinrail\n  sha: {sha}\n  base: {base}\n---\nUse Pinrail.\n"
            )
            .into_bytes(),
        )]
    }

    fn state(machine: &Machine, sha: &str, id: &str) -> State {
        machine
            .status(sha, &|_| Vec::new())
            .into_iter()
            .find(|a| a.id == id)
            .unwrap()
            .state
    }

    #[test]
    fn an_agent_is_connected_updated_and_disconnected_on_a_machine() {
        let home = home_with(&[".claude"]);
        let machine = Machine {
            home: home.path(),
            env: &env,
            has_program: &|_| false,
            shell: &no_shell,
        };
        let first = skill("one", "b1");
        let first = SkillFiles {
            files: &first,
            sha: "one",
        };
        assert_eq!(state(&machine, "one", "claude-code"), State::Absent);
        machine.connect("claude-code", &first).unwrap();
        assert_eq!(state(&machine, "one", "claude-code"), State::Connected);

        let second = skill("two", "b1");
        let second = SkillFiles {
            files: &second,
            sha: "two",
        };
        assert_eq!(state(&machine, "two", "claude-code"), State::Outdated);
        assert_eq!(machine.update_outdated(&second), ["Claude Code"]);
        assert_eq!(state(&machine, "two", "claude-code"), State::Connected);

        machine.disconnect("claude-code").unwrap();
        assert_eq!(state(&machine, "two", "claude-code"), State::Absent);
        assert!(machine.connect("nobody", &second).is_err());
    }

    #[test]
    fn an_agent_that_never_ran_is_connected_once_its_program_is_there() {
        let home = home_with(&[]);
        let machine = |has_program| Machine {
            home: home.path(),
            env: &env,
            has_program,
            shell: &no_shell,
        };
        let files = skill("one", "b1");
        let files = SkillFiles {
            files: &files,
            sha: "one",
        };
        let refused = machine(&|_| false)
            .connect("claude-code", &files)
            .unwrap_err();
        assert_eq!(refused, "Claude Code is not installed");
        assert!(!home.path().join(".claude").exists());

        let installed = machine(&|name| name == "claude");
        let found: Vec<_> = installed
            .status("one", &|_| Vec::new())
            .into_iter()
            .filter(|a| a.found)
            .map(|a| a.id)
            .collect();
        assert_eq!(found, ["claude-code"]);
        installed.connect("claude-code", &files).unwrap();
        assert_eq!(state(&installed, "one", "claude-code"), State::Connected);
    }

    #[test]
    fn a_plugin_refresh_rewrites_only_a_skill_with_the_same_base() {
        let home = home_with(&[".claude"]);
        let machine = Machine {
            home: home.path(),
            env: &env,
            has_program: &|_| false,
            shell: &no_shell,
        };
        let old = skill("one", "b1");
        machine
            .connect(
                "claude-code",
                &SkillFiles {
                    files: &old,
                    sha: "one",
                },
            )
            .unwrap();
        // another plugin list over the same app files: rewritten
        let plugins = skill("two", "b1");
        let plugins = SkillFiles {
            files: &plugins,
            sha: "two",
        };
        assert_eq!(machine.refresh_plugins(&plugins, "b1"), ["Claude Code"]);
        // a newer app's files: left for the person
        let newer = skill("three", "b2");
        let newer = SkillFiles {
            files: &newer,
            sha: "three",
        };
        assert!(machine.refresh_plugins(&newer, "b2").is_empty());
        let written =
            fs::read_to_string(home.path().join(".claude/skills/pinrail/SKILL.md")).unwrap();
        assert!(written.contains("sha: two"), "{written}");
    }
}
