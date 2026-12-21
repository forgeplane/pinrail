//! Installing `pinrail-host` and the `pinrail` command on a server, in
//! `~/.local/share/pinrail/bin`, with `pinrail` linked into
//! `~/.local/bin`.
//!
//! On a Linux server, the programs come from the release's archive for the
//! server's CPU, `pinrail-host-<version>-<target>.tar.gz`, whose signature
//! is checked with the updater's key, or from a folder of archives that a
//! development build names. On a Mac, they are this Mac's own:
//! `Pinrail Host.app`, whole, and the `pinrail` command, when their build
//! includes the server's CPU. The archive is streamed over the server's shared SSH
//! connection into a temporary folder, unpacked there, and each program is
//! run once before it is renamed into place, so that a copy cut short or a
//! program that does not run there changes nothing.

use std::path::{Path, PathBuf};
use std::time::Duration;

use base64::Engine;

/// Where the releases' files are downloaded from.
const RELEASES: &str = "https://github.com/forgeplane/pinrail/releases/download";

/// How long the copy and the checks on the server may take.
const INSTALL_FOR: Duration = Duration::from_secs(300);

/// The updater's public key, which signs the release's archives, as
/// `tauri.conf.json` holds it: the base64 of a minisign public key.
fn updater_key() -> String {
    let conf: serde_json::Value =
        serde_json::from_str(include_str!("../../../app/src-tauri/tauri.conf.json"))
            .expect("tauri.conf.json is JSON");
    conf["plugins"]["updater"]["pubkey"]
        .as_str()
        .expect("tauri.conf.json has the updater's key")
        .to_string()
}

/// The Rust target of the release's archive for a Linux server whose CPU
/// `uname -m` names.
pub fn linux_target(arch: &str) -> Option<&'static str> {
    match arch {
        "x86_64" | "amd64" => Some("x86_64-unknown-linux-musl"),
        "aarch64" | "arm64" => Some("aarch64-unknown-linux-musl"),
        _ => None,
    }
}

/// The name of the release's archive for `target`.
pub fn archive_name(version: &str, target: &str) -> String {
    format!("pinrail-host-{version}-{target}.tar.gz")
}

/// Checks `data` against a signature as `tauri signer sign` writes it: the
/// base64 of a minisign signature, made with the key whose public half
/// `key` holds, as `tauri.conf.json` does.
pub fn verify(data: &[u8], signature: &str, key: &str) -> Result<(), String> {
    let text = |b64: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
    };
    let key = text(key)
        .and_then(|k| minisign_verify::PublicKey::decode(&k).ok())
        .ok_or("The updater's key cannot be read.")?;
    let signature = text(signature)
        .and_then(|s| minisign_verify::Signature::decode(&s).ok())
        .ok_or("The archive's signature cannot be read.")?;
    key.verify(data, &signature, false)
        .map_err(|_| "The archive's signature does not match it.".to_string())
}

/// Where an install or an uninstall has got to, for the person to see.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    /// Reading or packing the programs on this computer.
    Preparing,
    /// Downloading the release's archive, with the bytes so far and in all.
    Downloading(u64, u64),
    /// Sending the archive to the server, with the bytes so far and in all.
    Copying(u64, u64),
    /// Waiting while the server unpacks the programs and runs them.
    Checking,
    /// Reading what the server has now.
    Probing,
    /// Stopping the host and deleting Pinrail from the server.
    Uninstalling,
}

impl Stage {
    pub fn json(self) -> serde_json::Value {
        use serde_json::json;
        match self {
            Stage::Preparing => json!({"stage": "preparing"}),
            Stage::Downloading(done, total) => {
                json!({"stage": "downloading", "done": done, "total": total})
            }
            Stage::Copying(done, total) => {
                json!({"stage": "copying", "done": done, "total": total})
            }
            Stage::Checking => json!({"stage": "checking"}),
            Stage::Probing => json!({"stage": "probing"}),
            Stage::Uninstalling => json!({"stage": "uninstalling"}),
        }
    }
}

/// What an install reports its stage to.
pub type Report = std::sync::Arc<dyn Fn(Stage) + Send + Sync>;

/// The archive for `target`: from `local`, a development build's folder of
/// archives, as it is; else from the cache in `cache`, or the release,
/// with its signature checked.
pub async fn archive(
    local: Option<&Path>,
    cache: &Path,
    version: &str,
    target: &str,
    report: &Report,
) -> Result<Vec<u8>, String> {
    let name = archive_name(version, target);
    if let Some(dir) = local {
        return std::fs::read(dir.join(&name)).map_err(|e| {
            format!(
                "{} cannot be read ({e}). Build it with `mise run host:archive`.",
                dir.join(&name).display()
            )
        });
    }
    let key = updater_key();
    let cached = cache.join(&name);
    let signed = |data: &[u8], signature: &str| verify(data, signature, &key);
    if let (Ok(data), Ok(signature)) = (
        std::fs::read(&cached),
        std::fs::read_to_string(cache.join(format!("{name}.sig"))),
    ) && signed(&data, &signature).is_ok()
    {
        return Ok(data);
    }
    let url = format!("{RELEASES}/v{version}/{name}");
    let report = report.clone();
    let (data, signature) = tokio::task::spawn_blocking(move || {
        let signature = download(&format!("{url}.sig"), &|_, _| {})?;
        let data = download(&url, &|done, total| report(Stage::Downloading(done, total)))?;
        Ok::<_, String>((data, String::from_utf8_lossy(&signature).into_owned()))
    })
    .await
    .map_err(|e| e.to_string())??;
    signed(&data, &signature)?;
    // kept for the next server; a cache that cannot be written costs only
    // a download
    let _ = std::fs::create_dir_all(cache)
        .and_then(|()| std::fs::write(&cached, &data))
        .and_then(|()| std::fs::write(cache.join(format!("{name}.sig")), &signature));
    Ok(data)
}

/// The file at `url`, at most 100 MB, telling `progress` the bytes so far
/// and the size the server gave, or 0.
fn download(url: &str, progress: &dyn Fn(u64, u64)) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let failed = |e: &dyn std::fmt::Display| format!("{url} could not be downloaded: {e}");
    // a stalled download fails instead of keeping the install going for good
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(30)))
        .timeout_recv_response(Some(Duration::from_secs(60)))
        .timeout_recv_body(Some(Duration::from_secs(10 * 60)))
        .build()
        .into();
    let mut response = agent.get(url).call().map_err(|e| failed(&e))?;
    let total = response.body().content_length().unwrap_or(0);
    let mut reader = response
        .body_mut()
        .with_config()
        .limit(100 * 1024 * 1024)
        .reader();
    let mut data = Vec::new();
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut chunk).map_err(|e| failed(&e))?;
        if n == 0 {
            return Ok(data);
        }
        data.extend_from_slice(&chunk[..n]);
        progress(data.len() as u64, total);
    }
}

/// What became of `~/.local/bin/pinrail`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Link {
    /// It was linked to the installed `pinrail`.
    Made,
    /// It already was.
    Kept,
    /// Another `pinrail` is there, which was left alone.
    Other,
}

/// The script that installs an archive of `size` bytes, read from standard
/// input, whose programs report `version`. The archive holds `pinrail` and
/// either `pinrail-host` or, from a Mac, `Pinrail Host.app`, which keeps
/// the bundle's signature; `pinrail-host` is then a link into it. It has
/// no single quote, so that
/// it can be passed quoted as one argument, and it prints `link=` and
/// `installed=` once it is done.
pub fn script(size: usize, version: &str) -> String {
    format!(
        r#"set -e
d="$HOME/.local/share/pinrail/bin"
mkdir -p "$d"
t=$(mktemp -d "$d/.install.XXXXXX")
trap "rm -rf \"$t\"" EXIT
head -c {size} > "$t/archive.tar.gz"
[ $(($(wc -c < "$t/archive.tar.gz"))) -eq {size} ] || {{ echo "The copy arrived incomplete." >&2; exit 3; }}
tar -xzf "$t/archive.tar.gz" -C "$t"
b="$t/Pinrail Host.app"
if [ -d "$b" ]; then h="$b/Contents/MacOS/pinrail-host"; else h="$t/pinrail-host"; fi
[ "$("$h" --version 2>&1)" = "pinrail-host/{version}" ] || {{ echo "The pinrail-host copied does not run there." >&2; exit 4; }}
[ "$("$t/pinrail" --version 2>&1)" = "pinrail {version}" ] || {{ echo "The pinrail copied does not run there." >&2; exit 4; }}
if [ -d "$b" ]; then
  rm -rf "$d/.previous.app"
  if [ -e "$d/Pinrail Host.app" ]; then mv "$d/Pinrail Host.app" "$d/.previous.app"; fi
  mv "$b" "$d/Pinrail Host.app"
  rm -rf "$d/.previous.app"
  ln -sfn "Pinrail Host.app/Contents/MacOS/pinrail-host" "$d/pinrail-host"
else
  mv -f "$t/pinrail-host" "$d/pinrail-host"
fi
mv -f "$t/pinrail" "$d/pinrail"
l="$HOME/.local/bin/pinrail"
if [ -L "$l" ] && [ "$(readlink "$l")" = "$d/pinrail" ]; then
  echo link=kept
elif [ -e "$l" ] || [ -L "$l" ]; then
  echo link=other
else
  mkdir -p "$HOME/.local/bin"
  ln -s "$d/pinrail" "$l"
  echo link=made
fi
echo installed={version}
"#
    )
}

/// Reads what the script printed, or `None` if it did not finish.
pub fn parse(output: &str, version: &str) -> Option<Link> {
    let mut link = None;
    let mut installed = false;
    for line in output.lines() {
        match line.trim() {
            "link=made" => link = Some(Link::Made),
            "link=kept" => link = Some(Link::Kept),
            "link=other" => link = Some(Link::Other),
            l if l == format!("installed={version}") => installed = true,
            _ => {}
        }
    }
    link.filter(|_| installed)
}

/// Installs `archive`, whose programs report `version`, on the server at
/// `target`, through its shared connection, with the options `shared`
/// gives, using `ssh`.
pub async fn install(
    ssh: &Path,
    shared: Vec<String>,
    target: &str,
    archive: &[u8],
    version: &str,
    report: &Report,
) -> Result<Link, String> {
    use tokio::io::AsyncWriteExt;
    let mut args = vec!["-o".into(), "BatchMode=yes".into(), "-T".into()];
    args.extend(shared);
    args.extend([
        "--".into(),
        target.into(),
        format!("sh -c '{}'", script(archive.len(), version)),
    ]);
    let mut child = tokio::process::Command::new(ssh)
        .args(&args)
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("ssh could not be run: {e}"))?;
    let mut stdin = child.stdin.take().expect("stdin is piped");
    let data = archive.to_vec();
    let report = report.clone();
    // written beside the wait, so that a server that stops reading does
    // not leave the copy waiting for good; the bytes count as sent once ssh
    // takes them, a little ahead of the server
    let writing = tokio::spawn(async move {
        let total = data.len() as u64;
        report(Stage::Copying(0, total));
        for (i, chunk) in data.chunks(64 * 1024).enumerate() {
            if stdin.write_all(chunk).await.is_err() {
                return;
            }
            report(Stage::Copying(
                ((i * 64 * 1024) + chunk.len()) as u64,
                total,
            ));
        }
        drop(stdin);
        report(Stage::Checking);
    });
    let out = tokio::time::timeout(INSTALL_FOR, child.wait_with_output())
        .await
        .map_err(|_| "The install did not finish in time.".to_string())?
        .map_err(|e| format!("ssh failed: {e}"))?;
    writing.abort();
    let stdout = String::from_utf8_lossy(&out.stdout);
    parse(&stdout, version).ok_or_else(|| {
        let said = String::from_utf8_lossy(&out.stderr);
        said.lines()
            .map(str::trim)
            .rfind(|l| !l.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| "The install did not finish.".to_string())
    })
}

/// The CPUs a Mach-O program is built for, by the names `uname -m` gives
/// on a Mac, or `None` for a file that is not one, such as a script.
pub fn macho_cpus(path: &Path) -> Option<Vec<&'static str>> {
    use std::io::Read;
    const ARM64: u32 = 0x0100_000c;
    const X86_64: u32 = 0x0100_0007;
    let name = |cpu: u32| match cpu {
        ARM64 => Some("arm64"),
        X86_64 => Some("x86_64"),
        _ => None,
    };
    let mut head = vec![0u8; 4096];
    let n = std::fs::File::open(path).ok()?.read(&mut head).ok()?;
    head.truncate(n);
    let word = |at: usize, big: bool| -> Option<u32> {
        let b: [u8; 4] = head.get(at..at + 4)?.try_into().ok()?;
        Some(if big {
            u32::from_be_bytes(b)
        } else {
            u32::from_le_bytes(b)
        })
    };
    match word(0, true)? {
        // a universal binary: its architectures follow, in big-endian
        0xcafe_babe => {
            let count = word(4, true)? as usize;
            Some(
                (0..count.min(16))
                    .filter_map(|i| word(8 + i * 20, true).and_then(name))
                    .collect(),
            )
        }
        // a thin 64-bit binary, in the machine's own byte order
        0xcffa_edfe => Some(word(4, false).and_then(name).into_iter().collect()),
        _ => None,
    }
}

/// The name `uname -m` gives on a Mac for this Mac's CPU.
fn own_cpu() -> &'static str {
    match std::env::consts::ARCH {
        "aarch64" => "arm64",
        other => other,
    }
}

/// An archive of this Mac's `pinrail-host`, whole with its bundle when it
/// is `Pinrail Host.app/Contents/MacOS/pinrail-host`, and its `pinrail`
/// command `cli`, for a Mac server whose CPU `uname -m` names as `cpu`.
pub fn mac_archive(host: &Path, cli: &Path, cpu: &str) -> Result<Vec<u8>, String> {
    let cpu = if cpu == "aarch64" { "arm64" } else { cpu };
    for program in [host, cli] {
        if !program.is_file() {
            return Err(format!("{} is not there to copy.", program.display()));
        }
        // a program of no known format runs on this Mac's CPU, as a test's
        // script does
        let cpus = macho_cpus(program).unwrap_or_else(|| vec![own_cpu()]);
        if !cpus.contains(&cpu) {
            return Err(format!(
                "This Mac's {} is built for {}, not for the server's {cpu}.",
                program.file_name().unwrap_or_default().to_string_lossy(),
                cpus.join(" and ")
            ));
        }
    }
    let staging = tempfile::tempdir().map_err(|e| e.to_string())?;
    std::fs::copy(cli, staging.path().join("pinrail")).map_err(|e| e.to_string())?;
    let bundle = host
        .ancestors()
        .nth(3)
        .filter(|b| b.file_name().is_some_and(|n| n == "Pinrail Host.app"));
    let mut tar = std::process::Command::new("tar");
    // macOS's tar leaves out its ._ metadata files
    tar.env("COPYFILE_DISABLE", "1").arg("-czf").arg("-");
    match bundle {
        Some(bundle) => {
            tar.arg("-C")
                .arg(bundle.parent().unwrap_or(Path::new("/")))
                .arg("Pinrail Host.app");
        }
        None => {
            std::fs::copy(host, staging.path().join("pinrail-host")).map_err(|e| e.to_string())?;
            tar.arg("-C").arg(staging.path()).arg("pinrail-host");
        }
    }
    let out = tar
        .arg("-C")
        .arg(staging.path())
        .arg("pinrail")
        .output()
        .map_err(|e| format!("tar could not be run: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "tar failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(out.stdout)
}

/// Where the programs installed on a server come from.
#[derive(Debug, Clone)]
pub struct Sources {
    /// A development build's folder of Linux archives, used instead of the
    /// release's.
    pub archives: Option<PathBuf>,
    /// Where downloaded archives are kept.
    pub cache: PathBuf,
    /// This computer's `pinrail-host`, for a Mac server.
    pub host_binary: PathBuf,
    /// This computer's `pinrail` command, for a Mac server, if the app
    /// carries one.
    pub cli_binary: Option<PathBuf>,
}

/// The cache of downloaded archives, in the data folder.
pub fn cache_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("host-archives")
}

/// Whether the version `there` is older than `here`, comparing the
/// numbers of `major.minor.patch`.
pub fn older(there: &str, here: &str) -> bool {
    let numbers = |v: &str| -> Vec<u64> {
        v.split(['-', '+'])
            .next()
            .unwrap_or("")
            .split('.')
            .map(|n| n.parse().unwrap_or(0))
            .collect()
    };
    numbers(there) < numbers(here)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_server_cpu_names_its_archive() {
        assert_eq!(linux_target("x86_64"), Some("x86_64-unknown-linux-musl"));
        assert_eq!(linux_target("aarch64"), Some("aarch64-unknown-linux-musl"));
        assert_eq!(linux_target("armv7l"), None);
        assert_eq!(
            archive_name("0.7.0", "x86_64-unknown-linux-musl"),
            "pinrail-host-0.7.0-x86_64-unknown-linux-musl.tar.gz"
        );
    }

    #[test]
    fn the_updater_key_is_read_from_the_app_config() {
        let key = base64::engine::general_purpose::STANDARD
            .decode(updater_key())
            .unwrap();
        assert!(
            String::from_utf8(key)
                .unwrap()
                .contains("minisign public key")
        );
    }

    // a key pair made with `tauri signer generate`, and a signature it made
    // with `tauri signer sign` of the file below
    const KEY: &str = include_str!("../../tests/fixtures/signer/key.pub");
    const SIGNATURE: &str = include_str!("../../tests/fixtures/signer/signed.txt.sig");
    const SIGNED: &[u8] = include_bytes!("../../tests/fixtures/signer/signed.txt");

    #[test]
    fn a_signature_from_the_key_is_accepted_and_anything_else_refused() {
        assert_eq!(verify(SIGNED, SIGNATURE, KEY), Ok(()));
        assert!(verify(b"something else", SIGNATURE, KEY).is_err());
        assert!(verify(SIGNED, SIGNATURE, &updater_key()).is_err());
        assert!(verify(SIGNED, "not a signature", KEY).is_err());
    }

    #[test]
    fn the_script_says_what_became_of_the_link() {
        assert_eq!(
            parse("link=made\ninstalled=0.7.0\n", "0.7.0"),
            Some(Link::Made)
        );
        assert_eq!(
            parse("link=other\ninstalled=0.7.0\n", "0.7.0"),
            Some(Link::Other)
        );
        assert_eq!(parse("link=made\n", "0.7.0"), None);
        assert_eq!(parse("link=kept\ninstalled=0.6.0\n", "0.7.0"), None);
    }

    #[test]
    fn the_script_has_no_single_quote() {
        assert!(!script(1, "0.7.0").contains('\''));
    }

    #[test]
    fn a_program_names_the_cpus_it_is_built_for() {
        let this = std::env::current_exe().unwrap();
        if cfg!(target_os = "macos") {
            assert_eq!(macho_cpus(&this), Some(vec![own_cpu()]));
        }
        let script = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(script.path(), "#!/bin/sh\n").unwrap();
        assert_eq!(macho_cpus(script.path()), None);
    }

    #[test]
    fn versions_compare_by_their_numbers() {
        assert!(older("0.6.9", "0.7.0"));
        assert!(older("0.7.0", "0.10.0"));
        assert!(!older("0.7.0", "0.7.0"));
        assert!(!older("0.8.0", "0.7.0"));
    }
}
