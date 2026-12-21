//! The terminal host's integration tests, as one test binary: each file here is
//! a module of it, so the crate's tests are linked once.

mod common;

mod adopt;
mod attach;
mod cli;
mod filter;
mod foreground;
mod forward;
mod holder;
mod launch;
mod link;
mod many;
mod pair_code;
mod probe;
mod protocol;
mod prune;
mod pty;
mod serve;
mod stop;
mod submit;
mod terminals;
mod windows;
