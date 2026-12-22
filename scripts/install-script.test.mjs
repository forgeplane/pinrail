// End-to-end tests for website/public/install.sh across macOS and Linux
// (deb, rpm, AppImage), SHA-256 verification, --dry-run, and error paths.

import assert from "node:assert/strict";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "website", "public", "install.sh");
const REAL_MV = execFileSync("sh", ["-c", "command -v mv"], { encoding: "utf8" }).trim();

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function runInstaller(args = [], env = {}) {
  return new Promise((resolve) => {
    execFile(
      "/bin/sh",
      [SCRIPT, ...args],
      { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, encoding: "utf8", timeout: 15_000 },
      (error, stdout, stderr) => {
        const status = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ status, stdout, stderr });
      },
    );
  });
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeExecutable(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, { mode: 0o755 });
}

// Links the system's own commands into a test's PATH folder, which holds
// only what the test gives the script.
function linkTools(dir, tools) {
  for (const tool of tools) {
    const found = execFileSync("/bin/sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
    fs.symlinkSync(found, path.join(dir, tool));
  }
}

function buildTarGz(files) {
  const dir = makeTempDir("pinrail-tar-");
  try {
    for (const [rel, spec] of Object.entries(files)) {
      const target = path.join(dir, rel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, spec.content, { mode: spec.mode ?? 0o644 });
    }
    const out = path.join(dir, "out.tar.gz");
    const entries = Object.keys(files).map((rel) => rel.split("/")[0]);
    const uniqueTop = [...new Set(entries)];
    execFileSync("tar", ["-czf", out, "-C", dir, ...uniqueTop]);
    return fs.readFileSync(out);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function startAssetServer(assets, { checksumOverrides = {} } = {}) {
  const sums = Object.entries(assets)
    .map(([name, buf]) => `${checksumOverrides[name] ?? sha256(buf)}  ${name}`)
    .join("\n");
  const all = { ...assets, SHA256SUMS: Buffer.from(`${sums}\n`, "utf8") };

  const server = http.createServer((req, res) => {
    const name = path.basename(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
    if (!Object.hasOwn(all, name)) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/octet-stream" }).end(all[name]);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("--help prints usage and uninstall instructions", async () => {
  const res = await runInstaller(["--help"]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /curl -fsSL https:\/\/pinrail\.dev\/install\.sh \| sh/);
  assert.match(res.stdout, /--dry-run/);
  assert.match(res.stdout, /Uninstall:/);
});

test("--dry-run plans macOS, Linux deb/rpm/appimage, and pinned versions", async () => {
  const mac = await runInstaller(
    ["--dry-run", "--version", "0.8.0", "--app-dir", "/tmp/Apps", "--bin-dir", "/tmp/bin"],
    {
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
    },
  );
  assert.equal(mac.status, 0, mac.stderr);
  assert.match(mac.stdout, /releases\/download\/v0\.8\.0\/pinrail-app-universal\.app\.tar\.gz/);
  assert.match(mac.stdout, /Install:\s+\/tmp\/Apps\/Pinrail\.app/);
  assert.match(
    mac.stdout,
    /CLI link:\s+\/tmp\/bin\/pinrail -> \/tmp\/Apps\/Pinrail\.app\/Contents\/MacOS\/pinrail-cli/,
  );

  const debArm = await runInstaller(["--dry-run", "--format", "deb"], {
    PINRAIL_OS: "Linux",
    PINRAIL_ARCH: "aarch64",
  });
  assert.equal(debArm.status, 0, debArm.stderr);
  assert.match(debArm.stdout, /pinrail-app-arm64\.deb/);

  const rpmX64 = await runInstaller(["--dry-run", "--format", "rpm"], {
    PINRAIL_OS: "Linux",
    PINRAIL_ARCH: "x86_64",
  });
  assert.equal(rpmX64.status, 0, rpmX64.stderr);
  assert.match(rpmX64.stdout, /pinrail-app-x86_64\.rpm/);

  const appImageArm = await runInstaller(["--dry-run", "--format", "appimage"], {
    PINRAIL_OS: "Linux",
    PINRAIL_ARCH: "aarch64",
  });
  assert.equal(appImageArm.status, 0, appImageArm.stderr);
  assert.match(appImageArm.stdout, /pinrail-app-aarch64\.AppImage/);
  assert.match(appImageArm.stdout, /pinrail-cli-aarch64-unknown-linux-gnu\.tar\.gz/);
});

test("rejects unsupported platforms, architectures, and unknown flags", async () => {
  const win = await runInstaller(["--dry-run"], { PINRAIL_OS: "MINGW64_NT-10.0", PINRAIL_ARCH: "x86_64" });
  assert.notEqual(win.status, 0);
  assert.match(win.stderr, /pinrail\.dev\/download/);
  assert.match(win.stderr, /irm https:\/\/pinrail\.dev\/install\.ps1 \| iex/);

  const arm32 = await runInstaller(["--dry-run"], { PINRAIL_OS: "Linux", PINRAIL_ARCH: "armv7l" });
  assert.notEqual(arm32.status, 0);
  assert.match(arm32.stderr, /armv7l/);

  const badFlag = await runInstaller(["--bogus"]);
  assert.notEqual(badFlag.status, 0);
  assert.match(badFlag.stderr, /unknown option/);

  const badFmt = await runInstaller(["--dry-run", "--format", "apk"], { PINRAIL_OS: "Linux", PINRAIL_ARCH: "x86_64" });
  assert.notEqual(badFmt.status, 0);
  assert.match(badFmt.stderr, /unknown Linux format/);
});

function makeMacBundle(ver) {
  return buildTarGz({
    "Pinrail.app/Contents/Info.plist": { content: `<plist>${ver}</plist>\n` },
    "Pinrail.app/Contents/MacOS/pinrail-cli": { content: `#!/bin/sh\necho "pinrail ${ver}"\n`, mode: 0o755 },
  });
}

async function waitForFile(filePath, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (!fs.existsSync(filePath)) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${filePath}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

test("macOS install verifies SHA-256, extracts Pinrail.app, links CLI, and upgrades cleanly", async () => {
  const home = makeTempDir("pinrail-mac-home-");
  const appDir = path.join(home, "Applications");
  const binDir = path.join(home, ".local", "bin");
  const srv1 = await startAssetServer({ "pinrail-app-universal.app.tar.gz": makeMacBundle("0.8.0") });
  try {
    const res1 = await runInstaller(["--app-dir", appDir, "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
      PINRAIL_RELEASES_BASE: srv1.baseUrl,
      PINRAIL_SKIP_CODESIGN: "1",
    });
    assert.equal(res1.status, 0, res1.stderr);
    assert.match(res1.stdout, /Verified SHA-256/);
    assert.deepEqual(fs.readdirSync(appDir), ["Pinrail.app"]);
    assert.equal(
      fs.readlinkSync(path.join(binDir, "pinrail")),
      path.join(appDir, "Pinrail.app/Contents/MacOS/pinrail-cli"),
    );
    assert.equal(execFileSync(path.join(binDir, "pinrail"), { encoding: "utf8" }).trim(), "pinrail 0.8.0");
  } finally {
    await srv1.close();
  }

  // Re-run against a newer release to verify atomic upgrade
  const srv2 = await startAssetServer({ "pinrail-app-universal.app.tar.gz": makeMacBundle("0.8.1") });
  try {
    const res2 = await runInstaller(["--app-dir", appDir, "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
      PINRAIL_RELEASES_BASE: srv2.baseUrl,
      PINRAIL_SKIP_CODESIGN: "1",
    });
    assert.equal(res2.status, 0, res2.stderr);
    assert.deepEqual(fs.readdirSync(appDir), ["Pinrail.app"]);
    assert.equal(execFileSync(path.join(binDir, "pinrail"), { encoding: "utf8" }).trim(), "pinrail 0.8.1");
  } finally {
    await srv2.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("macOS upgrade restores previous Pinrail.app when moving staged bundle into place fails", async () => {
  const home = makeTempDir("pinrail-mac-fail-");
  const appDir = path.join(home, "Applications");
  const binDir = path.join(home, ".local", "bin");
  const shims = path.join(home, "shims");
  const srv1 = await startAssetServer({ "pinrail-app-universal.app.tar.gz": makeMacBundle("0.8.0") });
  const srv2 = await startAssetServer({ "pinrail-app-universal.app.tar.gz": makeMacBundle("0.8.1") });
  try {
    const res1 = await runInstaller(["--app-dir", appDir, "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
      PINRAIL_RELEASES_BASE: srv1.baseUrl,
      PINRAIL_SKIP_CODESIGN: "1",
    });
    assert.equal(res1.status, 0, res1.stderr);

    writeExecutable(
      path.join(shims, "mv"),
      `#!/bin/sh
case "$1" in
  *.Pinrail.stage.*) exit 1 ;;
esac
exec "${REAL_MV}" "$@"
`,
    );

    const res2 = await runInstaller(["--app-dir", appDir, "--bin-dir", binDir], {
      HOME: home,
      PATH: `${shims}:${process.env.PATH}`,
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
      PINRAIL_RELEASES_BASE: srv2.baseUrl,
      PINRAIL_SKIP_CODESIGN: "1",
    });
    assert.notEqual(res2.status, 0);
    assert.match(res2.stderr, /could not move Pinrail\.app/);
    assert.match(res2.stderr, /restored previous Pinrail\.app/);
    assert.deepEqual(fs.readdirSync(appDir), ["Pinrail.app"]);
    assert.equal(execFileSync(path.join(binDir, "pinrail"), { encoding: "utf8" }).trim(), "pinrail 0.8.0");
  } finally {
    await srv1.close();
    await srv2.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("macOS upgrade restores previous Pinrail.app when interrupted by SIGTERM after backup", async () => {
  const home = makeTempDir("pinrail-mac-sigterm-");
  const appDir = path.join(home, "Applications");
  const binDir = path.join(home, ".local", "bin");
  const shims = path.join(home, "shims");
  const readyFile = path.join(home, "swap-window-ready");
  const srv1 = await startAssetServer({ "pinrail-app-universal.app.tar.gz": makeMacBundle("0.8.0") });
  const srv2 = await startAssetServer({ "pinrail-app-universal.app.tar.gz": makeMacBundle("0.8.1") });
  let child = null;
  try {
    const res1 = await runInstaller(["--app-dir", appDir, "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
      PINRAIL_RELEASES_BASE: srv1.baseUrl,
      PINRAIL_SKIP_CODESIGN: "1",
    });
    assert.equal(res1.status, 0, res1.stderr);

    writeExecutable(
      path.join(shims, "mv"),
      `#!/bin/sh
case "$1" in
  *.Pinrail.stage.*)
    : > "${readyFile}"
    exec sleep 30
    ;;
esac
exec "${REAL_MV}" "$@"
`,
    );

    child = spawn("sh", [SCRIPT, "--app-dir", appDir, "--bin-dir", binDir], {
      detached: true,
      env: {
        PATH: `${shims}:${process.env.PATH}`,
        HOME: home,
        PINRAIL_OS: "Darwin",
        PINRAIL_ARCH: "arm64",
        PINRAIL_RELEASES_BASE: srv2.baseUrl,
        PINRAIL_SKIP_CODESIGN: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    const exitPromise = new Promise((resolve) => {
      child.once("close", (code, signal) => resolve({ code, signal }));
    });

    await waitForFile(readyFile);
    assert.equal(fs.existsSync(path.join(appDir, "Pinrail.app")), false);

    process.kill(-child.pid, "SIGTERM");
    const result = await exitPromise;
    child = null;

    assert.notEqual(result.code, 0);
    assert.match(stderr, /restored previous Pinrail\.app/);
    assert.deepEqual(fs.readdirSync(appDir), ["Pinrail.app"]);
    assert.equal(execFileSync(path.join(binDir, "pinrail"), { encoding: "utf8" }).trim(), "pinrail 0.8.0");
  } finally {
    if (child && child.pid) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // already exited
      }
    }
    await srv1.close();
    await srv2.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("macOS upgrade preserves backup instead of deleting it when rollback fails", async () => {
  const home = makeTempDir("pinrail-mac-preserve-");
  const appDir = path.join(home, "Applications");
  const binDir = path.join(home, ".local", "bin");
  const shims = path.join(home, "shims");
  const srv1 = await startAssetServer({ "pinrail-app-universal.app.tar.gz": makeMacBundle("0.8.0") });
  const srv2 = await startAssetServer({ "pinrail-app-universal.app.tar.gz": makeMacBundle("0.8.1") });
  try {
    const res1 = await runInstaller(["--app-dir", appDir, "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
      PINRAIL_RELEASES_BASE: srv1.baseUrl,
      PINRAIL_SKIP_CODESIGN: "1",
    });
    assert.equal(res1.status, 0, res1.stderr);

    writeExecutable(
      path.join(shims, "mv"),
      `#!/bin/sh
case "$1" in
  *.Pinrail.stage.* | *.Pinrail.backup.*) exit 1 ;;
esac
exec "${REAL_MV}" "$@"
`,
    );

    const res2 = await runInstaller(["--app-dir", appDir, "--bin-dir", binDir], {
      HOME: home,
      PATH: `${shims}:${process.env.PATH}`,
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
      PINRAIL_RELEASES_BASE: srv2.baseUrl,
      PINRAIL_SKIP_CODESIGN: "1",
    });
    assert.notEqual(res2.status, 0);
    assert.match(res2.stderr, /previous app backup preserved at/);
    const entries = fs.readdirSync(appDir);
    assert.equal(entries.length, 1);
    assert.match(entries[0], /^\.Pinrail\.backup\./);
    const preservedCli = path.join(appDir, entries[0], "Pinrail.app/Contents/MacOS/pinrail-cli");
    assert.equal(execFileSync(preservedCli, { encoding: "utf8" }).trim(), "pinrail 0.8.0");
  } finally {
    await srv1.close();
    await srv2.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Linux AppImage install verifies both archives and creates launcher, CLI, icon, and desktop entry", async () => {
  const home = makeTempDir("pinrail-linux-appimage-");
  const binDir = path.join(home, ".local", "bin");
  const dataHome = path.join(home, ".local", "share");
  const appImage = Buffer.from("#!/bin/sh\necho appimage-ok\n", "utf8");
  const cliTar = buildTarGz({
    pinrail: { content: "#!/bin/sh\necho 'pinrail 0.8.0'\n", mode: 0o755 },
  });
  const srv = await startAssetServer({
    "pinrail-app-amd64.AppImage": appImage,
    "pinrail-cli-x86_64-unknown-linux-gnu.tar.gz": cliTar,
  });
  try {
    const res = await runInstaller(["--format", "appimage", "--bin-dir", binDir], {
      HOME: home,
      XDG_DATA_HOME: dataHome,
      PINRAIL_OS: "Linux",
      PINRAIL_ARCH: "x86_64",
      PINRAIL_RELEASES_BASE: srv.baseUrl,
    });
    assert.equal(res.status, 0, res.stderr);
    const appPath = path.join(dataHome, "pinrail", "Pinrail.AppImage");
    assert.deepEqual(fs.readdirSync(path.join(dataHome, "pinrail")), ["Pinrail.AppImage"]);
    assert.deepEqual(fs.readdirSync(binDir).sort(), ["pinrail", "pinrail-desktop"]);
    assert.equal(fs.readlinkSync(path.join(binDir, "pinrail-desktop")), appPath);
    assert.equal(execFileSync(path.join(binDir, "pinrail-desktop"), { encoding: "utf8" }).trim(), "appimage-ok");
    assert.equal(execFileSync(path.join(binDir, "pinrail"), { encoding: "utf8" }).trim(), "pinrail 0.8.0");
    const desktop = fs.readFileSync(path.join(dataHome, "applications", "pinrail.desktop"), "utf8");
    assert.match(desktop, new RegExp(`Exec=${appPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} %U`));
    assert.match(fs.readFileSync(path.join(dataHome, "icons/hicolor/scalable/apps/pinrail.svg"), "utf8"), /<svg /);
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Linux deb and rpm installs verify checksums and invoke apt-get / dnf", async () => {
  const home = makeTempDir("pinrail-linux-pkgs-");
  const shims = path.join(home, "shims");
  const logFile = path.join(home, "calls.log");
  writeExecutable(path.join(shims, "sudo"), '#!/bin/sh\nexec "$@"\n');
  writeExecutable(path.join(shims, "apt-get"), `#!/bin/sh\necho "apt-get $*" >> "${logFile}"\n`);
  writeExecutable(path.join(shims, "dpkg"), "#!/bin/sh\nexit 0\n");
  writeExecutable(path.join(shims, "dpkg-deb"), "#!/bin/sh\necho pinrail\n");
  writeExecutable(path.join(shims, "dnf"), `#!/bin/sh\necho "dnf $*" >> "${logFile}"\n`);
  writeExecutable(path.join(shims, "rpm"), "#!/bin/sh\necho pinrail\n");

  const srv = await startAssetServer({
    "pinrail-app-amd64.deb": Buffer.from("fake-deb-payload", "utf8"),
    "pinrail-app-x86_64.rpm": Buffer.from("fake-rpm-payload", "utf8"),
  });
  try {
    const env = {
      HOME: home,
      PATH: `${shims}:${process.env.PATH}`,
      PINRAIL_OS: "Linux",
      PINRAIL_ARCH: "x86_64",
      PINRAIL_RELEASES_BASE: srv.baseUrl,
    };
    const debRes = await runInstaller(["--format", "deb"], env);
    assert.equal(debRes.status, 0, debRes.stderr);
    assert.match(debRes.stdout, /Uninstall: sudo apt remove pinrail$/m);

    const rpmRes = await runInstaller(["--format", "rpm"], env);
    assert.equal(rpmRes.status, 0, rpmRes.stderr);
    assert.match(rpmRes.stdout, /Uninstall: sudo dnf remove pinrail$/m);

    const log = fs.readFileSync(logFile, "utf8");
    // the package lists are refreshed first, or apt cannot find the app's libraries
    assert.match(log, /^apt-get update\napt-get install -y .*pinrail-app-amd64\.deb$/m);
    assert.match(log, /dnf install -y .*pinrail-app-x86_64\.rpm/);
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("rejects downloads whose SHA-256 does not match SHA256SUMS", async () => {
  const home = makeTempDir("pinrail-bad-sha-");
  const appDir = path.join(home, "Applications");
  const binDir = path.join(home, ".local", "bin");
  const srv = await startAssetServer(
    { "pinrail-app-universal.app.tar.gz": Buffer.from("tampered", "utf8") },
    { checksumOverrides: { "pinrail-app-universal.app.tar.gz": "0".repeat(64) } },
  );
  try {
    const res = await runInstaller(["--app-dir", appDir, "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
      PINRAIL_RELEASES_BASE: srv.baseUrl,
      PINRAIL_SKIP_CODESIGN: "1",
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /checksum mismatch/);
    assert.equal(fs.existsSync(path.join(appDir, "Pinrail.app")), false);
    assert.equal(fs.existsSync(path.join(binDir, "pinrail")), false);
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Linux auto format falls back to AppImage when apt-get exists without sudo", async () => {
  const home = makeTempDir("pinrail-linux-nosudo-");
  const shims = path.join(home, "shims");
  writeExecutable(path.join(shims, "apt-get"), "#!/bin/sh\nexit 0\n");
  writeExecutable(path.join(shims, "dpkg"), "#!/bin/sh\nexit 0\n");
  writeExecutable(path.join(shims, "id"), "#!/bin/sh\necho 1000\n");
  linkTools(shims, ["cat", "od"]);
  try {
    // only the shims: on many systems /bin is /usr/bin, which has sudo
    const res = await runInstaller(["--dry-run"], {
      HOME: home,
      PATH: shims,
      PINRAIL_OS: "Linux",
      PINRAIL_ARCH: "x86_64",
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /falling back to AppImage/);
    assert.match(res.stdout, /Format:\s+appimage/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--help names the Linux packages as they are installed", async () => {
  const res = await runInstaller(["--help"]);
  assert.match(res.stdout, /sudo apt remove pinrail$/m);
  assert.match(res.stdout, /sudo dnf remove pinrail$/m);
});

test("stops with a clear message when awk is missing", async () => {
  const home = makeTempDir("pinrail-no-awk-");
  const shims = path.join(home, "shims");
  writeExecutable(path.join(shims, "curl"), "#!/bin/sh\nexit 1\n");
  writeExecutable(path.join(shims, "tar"), "#!/bin/sh\nexit 1\n");
  linkTools(shims, ["cat", "od", "uname", "id"]);
  try {
    for (const [os, arch] of [
      ["Linux", "x86_64"],
      ["Darwin", "arm64"],
    ]) {
      const res = await runInstaller(["--format", "appimage", "--bin-dir", path.join(home, "bin")], {
        HOME: home,
        PATH: shims,
        PINRAIL_OS: os,
        PINRAIL_ARCH: arch,
        PINRAIL_APP_DIR: path.join(home, "Apps"),
        PINRAIL_RELEASES_BASE: "http://127.0.0.1:9",
      });
      assert.notEqual(res.status, 0);
      assert.match(res.stderr, /requires 'awk' to be installed/, os);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// A pinrail-host that prints its version and records each service command
// in $HOME/service.log.
function fakeHost(version) {
  return `#!/bin/sh
case "$1" in
  --version) echo "pinrail-host/${version}" ;;
  service) echo "$2" >> "$HOME/service.log" ;;
esac
`;
}

test("--server on Linux installs the host from the release, links it, and installs the service", async () => {
  const home = makeTempDir("pinrail-linux-server-");
  const binDir = path.join(home, ".local", "bin");
  const hostTar = buildTarGz({
    "pinrail-host": { content: fakeHost("0.8.1"), mode: 0o755 },
    pinrail: { content: "#!/bin/sh\necho 'pinrail 0.8.1'\n", mode: 0o755 },
  });
  const srv = await startAssetServer({
    "pinrail-host-0.8.1-aarch64-unknown-linux-musl.tar.gz": Buffer.from("not this one"),
    "pinrail-host-0.8.1-x86_64-unknown-linux-musl.tar.gz": hostTar,
    "pinrail-host-0.8.1-x86_64-unknown-linux-musl.tar.gz.sig": Buffer.from("signature"),
  });
  try {
    const res = await runInstaller(["--server", "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Linux",
      PINRAIL_ARCH: "x86_64",
      PINRAIL_RELEASES_BASE: srv.baseUrl,
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /Verified SHA-256 for pinrail-host-0\.8\.1-x86_64-unknown-linux-musl\.tar\.gz/);
    const dest = path.join(home, ".local", "share", "pinrail", "bin");
    assert.deepEqual(fs.readdirSync(dest).sort(), ["pinrail", "pinrail-host"]);
    assert.equal(fs.readlinkSync(path.join(binDir, "pinrail-host")), path.join(dest, "pinrail-host"));
    assert.equal(fs.readlinkSync(path.join(binDir, "pinrail")), path.join(dest, "pinrail"));
    assert.equal(fs.readFileSync(path.join(home, "service.log"), "utf8"), "install\n");
    assert.match(res.stdout, /pinrail-host"? pair-code/);
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--server on Linux over an earlier install replaces the host and installs the service again", async () => {
  const home = makeTempDir("pinrail-linux-server-again-");
  const binDir = path.join(home, ".local", "bin");
  const dest = path.join(home, ".local", "share", "pinrail", "bin");
  const install = async (version) => {
    const hostTar = buildTarGz({
      "pinrail-host": { content: fakeHost(version), mode: 0o755 },
      pinrail: { content: `#!/bin/sh\necho 'pinrail ${version}'\n`, mode: 0o755 },
    });
    const srv = await startAssetServer({
      [`pinrail-host-${version}-x86_64-unknown-linux-musl.tar.gz`]: hostTar,
      [`pinrail-host-${version}-x86_64-unknown-linux-musl.tar.gz.sig`]: Buffer.from("signature"),
    });
    try {
      const res = await runInstaller(["--server", "--bin-dir", binDir], {
        HOME: home,
        PINRAIL_OS: "Linux",
        PINRAIL_ARCH: "x86_64",
        PINRAIL_RELEASES_BASE: srv.baseUrl,
      });
      assert.equal(res.status, 0, res.stderr);
    } finally {
      await srv.close();
    }
  };
  try {
    await install("0.8.1");
    await install("0.8.2");
    assert.deepEqual(fs.readdirSync(dest).sort(), ["pinrail", "pinrail-host"]);
    assert.match(fs.readFileSync(path.join(dest, "pinrail-host"), "utf8"), /pinrail-host\/0\.8\.2/);
    assert.match(fs.readFileSync(path.join(dest, "pinrail"), "utf8"), /pinrail 0\.8\.2/);
    assert.equal(fs.readlinkSync(path.join(binDir, "pinrail-host")), path.join(dest, "pinrail-host"));
    assert.equal(fs.readlinkSync(path.join(binDir, "pinrail")), path.join(dest, "pinrail"));
    assert.equal(fs.readFileSync(path.join(home, "service.log"), "utf8"), "install\ninstall\n");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--server on Linux leaves a pinrail command that is not its link alone", async () => {
  const home = makeTempDir("pinrail-linux-server-cli-");
  const binDir = path.join(home, ".local", "bin");
  writeExecutable(path.join(binDir, "pinrail"), "#!/bin/sh\necho 'pinrail from the app'\n");
  const hostTar = buildTarGz({
    "pinrail-host": { content: fakeHost("0.8.1"), mode: 0o755 },
    pinrail: { content: "#!/bin/sh\necho 'pinrail 0.8.1'\n", mode: 0o755 },
  });
  const srv = await startAssetServer({ "pinrail-host-0.8.1-aarch64-unknown-linux-musl.tar.gz": hostTar });
  try {
    const res = await runInstaller(["--server", "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Linux",
      PINRAIL_ARCH: "aarch64",
      PINRAIL_RELEASES_BASE: srv.baseUrl,
    });
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /left .*pinrail as it is/);
    assert.equal(execFileSync(path.join(binDir, "pinrail"), { encoding: "utf8" }).trim(), "pinrail from the app");
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--server on Linux stops when the release has no host for the machine", async () => {
  const home = makeTempDir("pinrail-linux-server-none-");
  const srv = await startAssetServer({ "pinrail-app-amd64.AppImage": Buffer.from("app") });
  try {
    const res = await runInstaller(["--server"], {
      HOME: home,
      PINRAIL_OS: "Linux",
      PINRAIL_ARCH: "x86_64",
      PINRAIL_RELEASES_BASE: srv.baseUrl,
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /no Pinrail host for x86_64-unknown-linux-musl/);
    assert.equal(fs.existsSync(path.join(home, "service.log")), false);
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--server --dry-run plans the host and the service", async () => {
  const res = await runInstaller(["--server", "--dry-run"], { PINRAIL_OS: "Linux", PINRAIL_ARCH: "aarch64" });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /pinrail-host-<version>-aarch64-unknown-linux-musl\.tar\.gz/);
  assert.match(res.stdout, /Service:\s+pinrail-host service install/);
});

test("--server on macOS installs the app and the service of the host inside it", async () => {
  const home = makeTempDir("pinrail-mac-server-");
  const appDir = path.join(home, "Applications");
  const binDir = path.join(home, ".local", "bin");
  const host = "Pinrail.app/Contents/Helpers/Pinrail Host.app/Contents/MacOS/pinrail-host";
  const bundle = buildTarGz({
    "Pinrail.app/Contents/Info.plist": { content: "<plist>0.8.1</plist>\n" },
    "Pinrail.app/Contents/MacOS/pinrail-cli": { content: '#!/bin/sh\necho "pinrail 0.8.1"\n', mode: 0o755 },
    [host]: { content: fakeHost("0.8.1"), mode: 0o755 },
  });
  const srv = await startAssetServer({ "pinrail-app-universal.app.tar.gz": bundle });
  try {
    const res = await runInstaller(["--server", "--app-dir", appDir, "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
      PINRAIL_RELEASES_BASE: srv.baseUrl,
      PINRAIL_SKIP_CODESIGN: "1",
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.readlinkSync(path.join(binDir, "pinrail-host")), path.join(appDir, host));
    assert.equal(fs.readFileSync(path.join(home, "service.log"), "utf8"), "install\n");
    assert.match(res.stdout, /pinrail-host"? pair-code/);
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// The command the installer prints after "Uninstall: ".
function uninstallLine(stdout) {
  const line = stdout.split("\n").find((l) => l.startsWith("Uninstall: "));
  assert.ok(line, stdout);
  return line.slice("Uninstall: ".length);
}

test("--server on Linux removes only what it installed, and leaves another link and file alone", async () => {
  const home = makeTempDir("pinrail-linux-server-remove-");
  const binDir = path.join(home, ".local", "bin");
  const dest = path.join(home, ".local", "share", "pinrail", "bin");
  // a pinrail-host link of another program, and a file of the person's
  const other = path.join(home, "other-host");
  writeExecutable(other, "#!/bin/sh\n");
  fs.mkdirSync(binDir, { recursive: true });
  fs.symlinkSync(other, path.join(binDir, "pinrail-host"));
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, "notes.txt"), "mine\n");
  const hostTar = buildTarGz({
    "pinrail-host": { content: fakeHost("0.8.1"), mode: 0o755 },
    pinrail: { content: "#!/bin/sh\necho 'pinrail 0.8.1'\n", mode: 0o755 },
  });
  const srv = await startAssetServer({ "pinrail-host-0.8.1-x86_64-unknown-linux-musl.tar.gz": hostTar });
  try {
    const res = await runInstaller(["--server", "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Linux",
      PINRAIL_ARCH: "x86_64",
      PINRAIL_RELEASES_BASE: srv.baseUrl,
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.readlinkSync(path.join(binDir, "pinrail-host")), other);
    const line = uninstallLine(res.stdout);
    assert.doesNotMatch(line, /rm -rf/);
    const removed = spawnSync("/bin/sh", ["-c", line], { env: { PATH: process.env.PATH, HOME: home } });
    assert.equal(removed.status, 0, String(removed.stderr));
    assert.equal(fs.existsSync(path.join(dest, "pinrail-host")), false);
    assert.equal(fs.existsSync(path.join(binDir, "pinrail")), false);
    assert.equal(fs.readlinkSync(path.join(binDir, "pinrail-host")), other);
    assert.equal(fs.readFileSync(path.join(dest, "notes.txt"), "utf8"), "mine\n");
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--server on Linux names its commands in full when their folder is not on the PATH", async () => {
  const home = makeTempDir("pinrail-linux-server-path-");
  const binDir = path.join(home, "bin-not-on-path");
  const hostTar = buildTarGz({
    "pinrail-host": { content: fakeHost("0.8.1"), mode: 0o755 },
    pinrail: { content: "#!/bin/sh\necho 'pinrail 0.8.1'\n", mode: 0o755 },
  });
  const srv = await startAssetServer({ "pinrail-host-0.8.1-x86_64-unknown-linux-musl.tar.gz": hostTar });
  try {
    const res = await runInstaller(["--server", "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Linux",
      PINRAIL_ARCH: "x86_64",
      PINRAIL_RELEASES_BASE: srv.baseUrl,
    });
    assert.equal(res.status, 0, res.stderr);
    const host = path.join(home, ".local", "share", "pinrail", "bin", "pinrail-host");
    assert.ok(res.stdout.includes(`"${host}" pair-code`), res.stdout);
    assert.ok(uninstallLine(res.stdout).startsWith(`"${host}" service remove`), res.stdout);
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("--server on macOS says how to pair and remove the service, and leaves another pinrail alone", async () => {
  const home = makeTempDir("pinrail-mac-server-text-");
  const appDir = path.join(home, "Applications");
  const binDir = path.join(home, ".local", "bin");
  writeExecutable(path.join(binDir, "pinrail"), "#!/bin/sh\necho 'pinrail of my own'\n");
  const host = "Pinrail.app/Contents/Helpers/Pinrail Host.app/Contents/MacOS/pinrail-host";
  const bundle = buildTarGz({
    "Pinrail.app/Contents/Info.plist": { content: "<plist>0.8.1</plist>\n" },
    "Pinrail.app/Contents/MacOS/pinrail-cli": { content: '#!/bin/sh\necho "pinrail 0.8.1"\n', mode: 0o755 },
    [host]: { content: fakeHost("0.8.1"), mode: 0o755 },
  });
  const srv = await startAssetServer({ "pinrail-app-universal.app.tar.gz": bundle });
  try {
    const res = await runInstaller(["--server", "--app-dir", appDir, "--bin-dir", binDir], {
      HOME: home,
      PINRAIL_OS: "Darwin",
      PINRAIL_ARCH: "arm64",
      PINRAIL_RELEASES_BASE: srv.baseUrl,
      PINRAIL_SKIP_CODESIGN: "1",
    });
    assert.equal(res.status, 0, res.stderr);
    assert.doesNotMatch(res.stdout, /open Pinrail/);
    assert.match(uninstallLine(res.stdout), /service remove/);
    assert.equal(execFileSync(path.join(binDir, "pinrail"), { encoding: "utf8" }).trim(), "pinrail of my own");
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
