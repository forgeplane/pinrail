//! The servers agents run on: reaching them over SSH, installing and
//! uninstalling Pinrail there, and pairing this computer with their hosts.

pub mod code_pair;
pub mod config;
pub mod device;
pub mod direct;
pub mod install;
pub mod login;
pub mod pair;
pub mod probe;
pub(crate) mod ssh;
pub mod uninstall;
