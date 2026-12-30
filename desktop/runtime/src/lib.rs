//! What Pinrail knows about each coding agent, shared by the app and the
//! CLI: how to tell which agent a command runs under, and where each agent
//! keeps its configuration and skills.

pub mod agent;
mod agents;
pub mod checkout;
pub mod connection;
pub mod detect;
pub mod history;
pub mod hooks;
pub mod integration;
pub mod process;
pub mod registry;
pub mod scrub;
pub mod setup;
pub mod skills;
mod trusted;
pub mod usage;

pub use agent::{
    Agent, BlockedCheck, Env, Hint, HintStatus, StartPlan, StartRequest, SubmitPlan,
    TranscriptTurn, adapter, connector, reserved_arg, runs_as, skips_checks, split_args,
    start_plan, with_read_folder,
};
pub use agents::is_cursor_command;
pub use registry::{AgentSpec, Folders, all, find};
pub use trusted::trust_chats;
