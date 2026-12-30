//! Builds libghostty-vt from the release `ghostty.lock` pins, and links it
//! statically.
//!
//! The two tarballs are downloaded once, checked against their SHA-256
//! sums, and kept with the built library in a cache shared by every build
//! profile, under the target folder's `ghostty/<version>`. They are
//! unpacked into this build's own `OUT_DIR`, and the sources are removed
//! once the library is built. The build itself runs offline: Zig takes its
//! packages from the dependency tarball.
//!
//! - `PINRAIL_GHOSTTY_STUB=1` builds nothing and links nothing, for a type
//!   check or clippy on a machine without Zig.
//! - `PINRAIL_GHOSTTY_SRC=<folder>` takes the tarballs from a folder, such
//!   as the one `mise run ghostty:fetch` fills, instead of downloading them.
//! - `PINRAIL_GHOSTTY_CACHE=<folder>` keeps the cache there instead.
//! - `ZIG=<path>` names the Zig to build with; otherwise `zig` on the PATH.

use std::env;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;

use sha2::{Digest, Sha256};

/// What ghostty.lock pins.
struct Lock {
    version: String,
    zig: String,
    source: (String, String),
    deps: (String, String),
}

/// Reads ghostty.lock: `key = "value"` lines, under `[source]` and `[deps]`
/// for the two tarballs.
fn lock(text: &str) -> Lock {
    let mut section = "";
    let mut values = std::collections::HashMap::new();
    for line in text.lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some(name) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            section = name;
            continue;
        }
        if let Some((key, value)) = line.split_once('=') {
            let key = match section {
                "" => key.trim().to_string(),
                _ => format!("{section}.{}", key.trim()),
            };
            values.insert(key, value.trim().trim_matches('"').to_string());
        }
    }
    let get = |key: &str| {
        values
            .get(key)
            .cloned()
            .unwrap_or_else(|| panic!("ghostty.lock has no {key}"))
    };
    Lock {
        version: get("version"),
        zig: get("zig"),
        source: (get("source.url"), get("source.sha256")),
        deps: (get("deps.url"), get("deps.sha256")),
    }
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    // set once the library is built and linked, for the tests that need it
    println!("cargo::rustc-check-cfg=cfg(ghostty_built)");
    println!("cargo:rerun-if-changed=ghostty.lock");
    for var in [
        "PINRAIL_GHOSTTY_STUB",
        "PINRAIL_GHOSTTY_SRC",
        "PINRAIL_GHOSTTY_CACHE",
        "ZIG",
    ] {
        println!("cargo:rerun-if-env-changed={var}");
    }
    if env::var_os("CARGO_FEATURE_GHOSTTY").is_none() {
        return;
    }
    if env::var("PINRAIL_GHOSTTY_STUB").is_ok_and(|v| v == "1") {
        return;
    }

    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let lock = lock(&fs::read_to_string(manifest.join("ghostty.lock")).unwrap());
    let target = env::var("TARGET").unwrap();
    let cache = cache_dir().join(&lock.version);
    fs::create_dir_all(&cache).unwrap();
    let (library, link_name) = static_library(&target);

    let prefix = cache.join(&target);
    if !prefix.join("lib").join(library).exists() {
        let zig = zig(&lock);
        // unpacked for this build alone, so that two builds for different
        // targets do not share the sources, and nothing of them is left in
        // the target folder, where CI's Rust cache would keep them
        let work = PathBuf::from(env::var("OUT_DIR").unwrap()).join("ghostty-sources");
        let _ = fs::remove_dir_all(&work);
        fs::create_dir_all(&work).unwrap();
        let source = unpacked(&cache, &work, &lock.source, &lock.version);
        let deps = unpacked(&cache, &work, &lock.deps, &lock.version);
        build(
            &zig,
            &lock.version,
            &source,
            &deps,
            &prefix,
            &target,
            library,
        );
        let _ = fs::remove_dir_all(&work);
    }
    // a folder with the static archive alone: beside the shared library,
    // the macOS linker takes the shared one
    let archive = prefix.join("static");
    if !archive.join(library).exists() {
        fs::create_dir_all(&archive).unwrap();
        fs::copy(prefix.join("lib").join(library), archive.join(library)).unwrap();
    }
    // for the test that checks every part of it is in the notices
    println!(
        "cargo:rustc-env=PINRAIL_GHOSTTY_ARCHIVE={}",
        archive.join(library).display()
    );
    println!("cargo:rustc-link-search=native={}", archive.display());
    println!("cargo:rustc-link-lib=static={link_name}");
    println!("cargo:rustc-cfg=ghostty_built");
}

/// Where the tarballs and the built library are kept: `PINRAIL_GHOSTTY_CACHE`,
/// or `ghostty` in the target folder, which every build profile shares.
fn cache_dir() -> PathBuf {
    if let Some(dir) = env::var_os("PINRAIL_GHOSTTY_CACHE") {
        return PathBuf::from(dir);
    }
    // OUT_DIR is `<target folder>/<profile>/build/<package>/out`, with the
    // target's name before the profile in a build with --target
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let above = out
        .ancestors()
        .nth(4)
        .expect("OUT_DIR is in a target folder");
    let target = env::var("TARGET").unwrap();
    let folder = match above.file_name().is_some_and(|name| *name == *target) {
        true => above.parent().unwrap(),
        false => above,
    };
    folder.join("ghostty")
}

/// The folder a tarball unpacks to in `work`, downloading it into `cache`
/// first if it is not there yet, and checking it.
fn unpacked(cache: &Path, work: &Path, (url, sha256): &(String, String), version: &str) -> PathBuf {
    let file = url.rsplit('/').next().unwrap();
    let tarball = match env::var_os("PINRAIL_GHOSTTY_SRC") {
        Some(dir) => PathBuf::from(dir).join(file),
        None => {
            let tarball = cache.join(file);
            if !tarball.exists() {
                download(url, &tarball);
            }
            tarball
        }
    };
    let actual = sha256_of(&tarball);
    if &actual != sha256 {
        panic!(
            "{} has SHA-256 {actual}, but ghostty.lock expects {sha256} for libghostty-vt {version}",
            tarball.display()
        );
    }
    run(Command::new("tar")
        .arg("-xzf")
        .arg(&tarball)
        .arg("-C")
        .arg(work));
    work.join(file.strip_suffix(".tar.gz").unwrap())
}

fn download(url: &str, to: &Path) {
    let partial = to.with_extension("download");
    run(Command::new("curl")
        .args([
            "--fail",
            "--silent",
            "--show-error",
            "--location",
            "--output",
        ])
        .arg(&partial)
        .arg(url));
    fs::rename(&partial, to).unwrap();
}

fn sha256_of(file: &Path) -> String {
    let mut hasher = Sha256::new();
    let mut reader =
        fs::File::open(file).unwrap_or_else(|e| panic!("reading {}: {e}", file.display()));
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buffer).unwrap();
        if n == 0 {
            break;
        }
        hasher.update(&buffer[..n]);
    }
    format!("{:x}", hasher.finalize())
}

/// The static library's file name and the name it is linked by: on Windows
/// (MSVC) it has a name of its own.
fn static_library(target: &str) -> (&'static str, &'static str) {
    if target.contains("-windows-") {
        ("ghostty-vt-static.lib", "ghostty-vt-static")
    } else {
        ("libghostty-vt.a", "ghostty-vt")
    }
}

/// Zig's name for a Rust target, or `None` for the machine's own. Windows
/// is always named, so that Zig builds for MSVC's ABI, which Rust links
/// with, and not its own default.
fn zig_target(target: &str) -> Option<&'static str> {
    if env::var("HOST").ok().as_deref() == Some(target) && !target.contains("-windows-") {
        return None;
    }
    Some(match target {
        "aarch64-apple-darwin" => "aarch64-macos",
        "x86_64-apple-darwin" => "x86_64-macos",
        "x86_64-unknown-linux-gnu" => "x86_64-linux-gnu",
        "aarch64-unknown-linux-gnu" => "aarch64-linux-gnu",
        "x86_64-unknown-linux-musl" => "x86_64-linux-musl",
        "aarch64-unknown-linux-musl" => "aarch64-linux-musl",
        "x86_64-pc-windows-msvc" => "x86_64-windows-msvc",
        "aarch64-pc-windows-msvc" => "aarch64-windows-msvc",
        other => panic!("libghostty-vt: no Zig target is known for {other}"),
    })
}

/// The Zig to build with, checked to be the version ghostty.lock names.
fn zig(lock: &Lock) -> String {
    let zig = env::var("ZIG").unwrap_or_else(|_| "zig".to_string());
    let version = Command::new(&zig)
        .arg("version")
        .output()
        .unwrap_or_else(|e| {
            panic!(
                "libghostty-vt needs Zig {}, and `{zig}` did not run ({e}). Install it with \
                 `mise install`, or set PINRAIL_GHOSTTY_STUB=1 to type-check without it.",
                lock.zig
            )
        });
    let version = String::from_utf8_lossy(&version.stdout).trim().to_string();
    if !version.starts_with(&format!("{}.", lock.zig)) {
        panic!(
            "libghostty-vt needs Zig {}, but `{zig}` is {version}. Install it with `mise install`.",
            lock.zig
        );
    }

    zig
}

/// Builds the static library into `prefix`, offline, with empty Zig
/// caches of its own: Zig 0.17 can crash on a cache that already holds an
/// archive of a package. The local cache is given as an absolute path: on
/// Windows, Zig starts the tools it builds there by a path relative to the
/// source folder, from another folder, and does not find them.
///
/// The version is given, so that Ghostty's build does not ask git for it:
/// the sources are unpacked in the target folder, inside Pinrail's own
/// checkout, and a Pinrail release tag such as `v0.7.0` on its HEAD makes
/// that build stop.
fn build(
    zig: &str,
    version: &str,
    source: &Path,
    deps: &Path,
    prefix: &Path,
    target: &str,
    library: &str,
) {
    let work = prefix.with_extension("building");
    let _ = fs::remove_dir_all(&work);
    let zig_cache = work.join("zig-cache");
    let local_cache = work.join("local-cache");
    let installed = work.join("prefix");
    fs::create_dir_all(&zig_cache).unwrap();
    // On Windows, the executable itself, not a launcher such as mise's
    // shim, which needs a PATH the build below does not give it
    let program = match cfg!(windows) {
        true => zig_exe(zig)
            .or_else(|| which(zig))
            .unwrap_or_else(|| panic!("`{zig}` is not on the PATH")),
        false => PathBuf::from(zig),
    };
    let mut command = Command::new(&program);
    command
        .current_dir(source)
        .env("ZIG_GLOBAL_CACHE_DIR", &zig_cache)
        .env_remove("ZIG_LOCAL_CACHE_DIR")
        .arg("build")
        .arg("--cache-dir")
        .arg(&local_cache)
        .arg("--prefix")
        .arg(&installed)
        .arg("--system")
        .arg(deps)
        .args([
            "-Doptimize=ReleaseFast",
            "-Dcpu=baseline",
            "-Demit-xcframework=false",
            "-Dstrip=true",
        ])
        .arg(format!("-Dversion-string={version}"));
    if let Some(zig_target) = zig_target(target) {
        command.arg(format!("-Dtarget={zig_target}"));
    }
    // Zig on Windows can fail to start its helpers when PATH holds folder
    // junctions, as some installers make: it needs only Windows and its own
    // folder. Adapted from herdr-core's crates/ghostty-vt/build.rs.
    if cfg!(windows) {
        let root = PathBuf::from(env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into()));
        let path = env::join_paths([
            program.parent().unwrap().to_path_buf(),
            root.join("System32"),
            root,
        ]);
        command.env("PATH", path.unwrap());
    }
    run(&mut command);
    // a folder left without the library, as a cache can leave it
    let _ = fs::remove_dir_all(prefix);
    if fs::rename(&installed, prefix).is_err() && !prefix.join("lib").join(library).exists() {
        panic!("could not move {} into place", installed.display());
    }
    let _ = fs::remove_dir_all(&work);
}

fn run(command: &mut Command) {
    let status = command
        .status()
        .unwrap_or_else(|e| panic!("running {command:?}: {e}"));
    if !status.success() {
        panic!("{command:?} failed with {status}");
    }
}

/// The executable `zig` runs as, which `zig env` names.
fn zig_exe(zig: &str) -> Option<PathBuf> {
    let output = Command::new(zig).arg("env").output().ok()?;
    let text = String::from_utf8(output.stdout).ok()?;
    // ZON: `.zig_exe = "C:\\...\\zig.exe",`
    let line = text
        .lines()
        .find(|l| l.trim_start().starts_with(".zig_exe"))?;
    let quoted = line.split_once('"')?.1.rsplit_once('"')?.0;
    Some(PathBuf::from(quoted.replace("\\\\", "\\"))).filter(|p| p.is_file())
}

/// A program's full path, as a shell would find it.
fn which(program: &str) -> Option<PathBuf> {
    let program = Path::new(program);
    if program.components().count() > 1 {
        // from this folder, as the build runs Zig from another
        return Some(env::current_dir().ok()?.join(program));
    }
    env::split_paths(&env::var_os("PATH")?)
        .flat_map(|dir| {
            let mut exe = dir.join(program).into_os_string();
            // added, not swapped for an extension the name has, as in
            // zig-0.17
            exe.push(".exe");
            [dir.join(program), PathBuf::from(exe)]
        })
        .find(|p| p.is_file())
}
