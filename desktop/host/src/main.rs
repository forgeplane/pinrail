//! `pinrail-host`: runs the terminals of the agents Pinrail starts, in a
//! process that outlives the app.

mod cli;

fn main() -> std::process::ExitCode {
    cli::main()
}
