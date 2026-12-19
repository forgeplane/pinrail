//! The limits of the agents' subscriptions, asked of the agents' own
//! programs in the environment agents start from.

use std::path::Path;
use std::process::Command;
use std::time::Duration;

use pinrail_runtime::usage::{self, Usage, UsageCheck};

use crate::environment::find_program;

/// How long an agent has to answer. The core waits 40 seconds for a call.
const WITHIN: Duration = Duration::from_secs(20);

/// The limits of each agent installed here that can tell them, in the
/// registry's order. The agents are asked at the same time.
pub fn read(env: &[(String, String)]) -> Vec<Usage> {
    let path = env
        .iter()
        .find(|(k, _)| k == "PATH" || cfg!(windows) && k.eq_ignore_ascii_case("PATH"))
        .map(|(_, v)| v.as_str());
    std::thread::scope(|scope| {
        let asked: Vec<_> = pinrail_runtime::all()
            .iter()
            .filter_map(|agent| {
                let check = pinrail_runtime::adapter(agent.id)?.usage_check()?;
                let program = agent
                    .binaries
                    .iter()
                    .find_map(|name| find_program(name, path).filter(|p| p.is_file()))?;
                Some(scope.spawn(move || ask(agent, &check, &program, env)))
            })
            .collect();
        asked
            .into_iter()
            .filter_map(|asked| asked.join().ok())
            .collect()
    })
}

fn ask(
    agent: &'static pinrail_runtime::AgentSpec,
    check: &UsageCheck,
    program: &Path,
    env: &[(String, String)],
) -> Usage {
    let mut command = Command::new(program);
    // the host has no console, so Windows would open a window for one
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(
        &mut command,
        windows_sys::Win32::System::Threading::CREATE_NO_WINDOW,
    );
    command
        // a folder of no project's, whose settings would apply
        .current_dir(std::env::temp_dir())
        .env_clear()
        .envs(
            env.iter()
                .filter(|(name, _)| !pinrail_runtime::scrub::is_scrubbed(name))
                .map(|(name, value)| (name, value)),
        );
    usage::ask(agent, check, command, WITHIN)
}
