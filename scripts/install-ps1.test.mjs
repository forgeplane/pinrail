// Tests for website/public/install.ps1, run with Windows PowerShell on
// Windows: the help, the plans of --DryRun, and the checks that stop it
// before it installs anything. They leave the user's PATH and scheduled
// tasks alone, which a full install changes.

import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "website", "public", "install.ps1");
const skip = process.platform !== "win32" && "install.ps1 runs on Windows";

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

// Runs the script with its own LOCALAPPDATA and USERPROFILE, so that what it
// would install lands in a folder of the test's.
function runInstaller(args, env, home) {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT, ...args],
      {
        env: {
          ...process.env,
          LOCALAPPDATA: path.join(home, "AppData", "Local"),
          USERPROFILE: home,
          PINRAIL_VERSION: "",
          PINRAIL_RELEASES_BASE: "",
          ...env,
        },
        encoding: "utf8",
        timeout: 60_000,
      },
      (error, stdout, stderr) => {
        const status = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ status, stdout, stderr });
      },
    );
  });
}

// What the script installed in the test's folders: PowerShell makes a
// Microsoft folder there for its own caches, which is not the script's.
function installed(home) {
  const local = path.join(home, "AppData", "Local");
  const found = fs.readdirSync(local).filter((name) => name !== "Microsoft");
  if (fs.existsSync(path.join(home, ".local"))) {
    found.push(".local");
  }
  return found;
}

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "pinrail-ps1-"));
  fs.mkdirSync(path.join(home, "AppData", "Local"), { recursive: true });
  return home;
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

// Compiles the C# program `body`, the inside of a Main(string[] args), into
// the console program `out`, with the compiler Windows PowerShell has.
function compileProgram(out, body) {
  const source = `using System; using System.IO; using System.Threading;
public static class Program { public static int Main(string[] args) { ${body} } }`;
  const sourceFile = `${out}.cs`;
  fs.writeFileSync(sourceFile, source);
  execFileSync("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `Add-Type -TypeDefinition (Get-Content -Raw -LiteralPath '${sourceFile}') -OutputAssembly '${out}' -OutputType ConsoleApplication`,
  ]);
  fs.rmSync(sourceFile);
}

// A CLI that answers --version as `version` does, and otherwise runs for a
// minute, as one that an agent waits in.
function fakeCli(out, version) {
  compileProgram(
    out,
    `if (args.Length > 0 && args[0] == "--version") { Console.WriteLine("pinrail ${version}"); return 0; }
     Thread.Sleep(60000); return 0;`,
  );
}

// The user's environment in the registry, which a full install changes, put
// back as it was once `run` ends.
async function keepingUserEnvironment(home, run) {
  const saved = path.join(home, "environment.reg");
  execFileSync("reg.exe", ["export", "HKCU\\Environment", saved, "/y"]);
  try {
    await run();
  } finally {
    execFileSync("reg.exe", ["import", saved], { stdio: "ignore" });
  }
}

test("-Help prints the usage and how to uninstall", { skip }, async () => {
  const home = makeHome();
  try {
    const res = await runInstaller(["-Help"], {}, home);
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stdout, /irm https:\/\/pinrail\.dev\/install\.ps1 \| iex/);
    assert.match(res.stdout, /-Server/);
    assert.match(res.stdout, /Uninstall:/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("-DryRun plans the app, the server, and a pinned release", { skip }, async () => {
  const home = makeHome();
  try {
    const app = await runInstaller(["-DryRun"], { PINRAIL_ARCH: "AMD64" }, home);
    assert.equal(app.status, 0, app.stderr);
    assert.match(app.stdout, /releases\/latest\/download\/pinrail-app-x64\.exe/);
    assert.match(app.stdout, /\.local\\bin\\pinrail\.exe/);

    const server = await runInstaller(["-Server", "-DryRun"], { PINRAIL_ARCH: "ARM64" }, home);
    assert.equal(server.status, 0, server.stderr);
    assert.match(server.stdout, /pinrail-host-<version>-aarch64-pc-windows-msvc\.zip/);
    assert.match(server.stdout, /dev\.pinrail\.desktop\\bin\\pinrail-host\.exe/);
    assert.match(server.stdout, /pinrail-host service install/);

    const pinned = await runInstaller(["-DryRun", "-Version", "v0.8.0"], { PINRAIL_ARCH: "ARM64" }, home);
    assert.equal(pinned.status, 0, pinned.stderr);
    assert.match(pinned.stdout, /releases\/download\/v0\.8\.0\/pinrail-app-arm64\.exe/);

    assert.deepEqual(installed(home), []);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("stops on a processor Pinrail does not support", { skip }, async () => {
  const home = makeHome();
  try {
    const res = await runInstaller(["-DryRun"], { PINRAIL_ARCH: "x86" }, home);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /does not support this processor \(x86\)/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("stops before running an installer whose SHA-256 does not match", { skip }, async () => {
  const home = makeHome();
  const srv = await startAssetServer(
    { "pinrail-app-x64.exe": Buffer.from("not the installer") },
    { checksumOverrides: { "pinrail-app-x64.exe": "0".repeat(64) } },
  );
  try {
    const res = await runInstaller([], { PINRAIL_ARCH: "AMD64", PINRAIL_RELEASES_BASE: srv.baseUrl }, home);
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /checksum mismatch for pinrail-app-x64\.exe/);
    assert.deepEqual(installed(home), []);
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("-Server stops when the release has no host for the machine", { skip }, async () => {
  const home = makeHome();
  const srv = await startAssetServer({
    "pinrail-host-0.8.1-x86_64-pc-windows-msvc.zip": Buffer.from("x64 only"),
  });
  try {
    const res = await runInstaller(["-Server"], { PINRAIL_ARCH: "ARM64", PINRAIL_RELEASES_BASE: srv.baseUrl }, home);
    assert.notEqual(res.status, 0);
    // an administrator learns that the release lacks it; anyone else, before
    // anything is downloaded, that the task needs an administrator
    assert.match(res.stderr, /no Pinrail host for aarch64-pc-windows-msvc|needs an administrator/);
    assert.deepEqual(installed(home), []);
  } finally {
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("replaces a pinrail.exe that runs, and clears it away on the next run", { skip }, async () => {
  const home = makeHome();
  const programs = path.join(home, "programs");
  fs.mkdirSync(programs);
  const newCli = path.join(programs, "pinrail-cli.exe");
  fakeCli(newCli, "0.8.1");
  // the installer puts the CLI where the app's installer does
  const installer = path.join(programs, "installer.exe");
  compileProgram(
    installer,
    `if (args.Length != 1 || args[0] != "/S") { return 2; }
     string dir = Path.Combine(Environment.GetEnvironmentVariable("LOCALAPPDATA"), "Pinrail");
     Directory.CreateDirectory(dir);
     File.Copy(Environment.GetEnvironmentVariable("PINRAIL_TEST_CLI"), Path.Combine(dir, "pinrail-cli.exe"), true);
     return 0;`,
  );
  const binDir = path.join(home, ".local", "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const oldCli = path.join(binDir, "pinrail.exe");
  fakeCli(oldCli, "0.8.0");
  const running = spawn(oldCli, ["submit"], { stdio: "ignore" });
  const srv = await startAssetServer({ "pinrail-app-x64.exe": fs.readFileSync(installer) });
  const env = { PINRAIL_ARCH: "AMD64", PINRAIL_RELEASES_BASE: srv.baseUrl, PINRAIL_TEST_CLI: newCli };
  const aside = () => fs.readdirSync(binDir).filter((name) => name.startsWith(".pinrail-old"));
  try {
    await keepingUserEnvironment(home, async () => {
      const first = await runInstaller([], env, home);
      assert.equal(first.status, 0, first.stderr);
      assert.equal(execFileSync(oldCli, ["--version"], { encoding: "utf8" }).trim(), "pinrail 0.8.1");
      assert.equal(running.exitCode, null, "the old CLI stopped");
      // the old CLI still runs from where it was moved
      assert.equal(aside().length, 1);

      running.kill();
      await new Promise((resolve) => running.once("exit", resolve));
      const second = await runInstaller([], env, home);
      assert.equal(second.status, 0, second.stderr);
      assert.deepEqual(aside(), []);
    });
  } finally {
    if (running.exitCode === null && running.signalCode === null) {
      running.kill();
      await new Promise((resolve) => running.once("exit", resolve));
    }
    await srv.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
