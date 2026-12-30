//! What other programs read from the `pinrail-host` command line: the
//! version line a server's probe reads, and the data folder given before or
//! after a command.

use crate::common;

use std::process::Command;

use common::folders;

fn host() -> Command {
    Command::new(env!("CARGO_BIN_EXE_pinrail-host"))
}

#[test]
fn the_version_is_one_line_with_the_program_name() {
    let output = host().arg("--version").output().unwrap();
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        format!("pinrail-host/{}\n", env!("CARGO_PKG_VERSION"))
    );
}

#[test]
fn the_data_folder_may_come_before_or_after_the_command() {
    let folders = folders();
    let device = "ab".repeat(32);
    let paired = host()
        .args([
            "pair",
            "--device",
            &device,
            "--name",
            "MacBook",
            "--data-dir",
        ])
        .arg(&folders.data)
        .output()
        .unwrap();
    assert!(paired.status.success(), "{paired:?}");
    let key = host()
        .arg("--data-dir")
        .arg(&folders.data)
        .arg("key")
        .output()
        .unwrap();
    assert!(key.status.success());
    // the key that pair printed, read from the same folder
    let printed: serde_json::Value = serde_json::from_slice(&paired.stdout).unwrap();
    assert_eq!(
        String::from_utf8(key.stdout).unwrap().trim(),
        printed["key"].as_str().unwrap()
    );
}
