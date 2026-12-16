import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { stayAwake } from "./awake";
import { cliEnv, root, saveState, stateDir, type State } from "./state";

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

const exe = process.platform === "win32" ? ".exe" : "";

function buildCli(): string {
  const cli = process.env.PINRAIL_CLI ?? path.join(root, "cli", "target", "debug", `pinrail${exe}`);
  if (!process.env.PINRAIL_CLI) {
    console.log("e2e: building the CLI");
    execFileSync("cargo", ["build", "--quiet"], { cwd: path.join(root, "cli"), stdio: "inherit" });
  }
  if (!fs.existsSync(cli)) throw new Error(`CLI binary not found at ${cli}`);
  return cli;
}

/** The desktop app, which the CLI starts headless as the server. */
function buildDesktop(): string {
  const bin = process.env.PINRAIL_DESKTOP_BIN ?? path.join(root, "desktop", "target", "debug", `Pinrail${exe}`);
  if (!process.env.PINRAIL_DESKTOP_BIN) {
    console.log("e2e: building the desktop app");
    execFileSync("cargo", ["build", "--quiet", "-p", "pinrail-desktop"], {
      cwd: path.join(root, "desktop"),
      stdio: "inherit",
    });
  }
  if (!fs.existsSync(bin)) throw new Error(`desktop binary not found at ${bin}`);
  return bin;
}

/** Keeps the latest few runs, a failed one's data among them to look at,
 *  and removes the rest. */
function pruneRuns(keep = 3) {
  if (!fs.existsSync(stateDir)) return;
  const runs = fs
    .readdirSync(stateDir)
    .filter((name) => /^run-\d+$/.test(name))
    .sort((a, b) => Number(b.slice(4)) - Number(a.slice(4)));
  for (const name of runs.slice(keep)) {
    try {
      fs.rmSync(path.join(stateDir, name), { recursive: true, force: true });
    } catch {
      // on Windows a run's terminal host, which outlives its app for a few
      // minutes, keeps its program in the run's folder: a later run takes it
    }
  }
}

export default async function globalSetup() {
  stayAwake();
  const cli = buildCli();
  const desktopBin = buildDesktop();
  const port = await freePort();
  pruneRuns();
  const run = path.join(stateDir, `run-${Date.now()}`);
  const state: State = {
    url: `http://127.0.0.1:${port}`,
    port,
    cli,
    dataDir: path.join(run, "data"),
    configDir: path.join(run, "config"),
    desktopBin,
  };
  fs.mkdirSync(state.dataDir, { recursive: true });
  fs.mkdirSync(state.configDir, { recursive: true });
  saveState(state);

  console.log(`e2e: starting the server on ${state.url} (data in ${run})`);
  // The output goes to a file, not a pipe: on Windows the server the
  // command starts can hold a pipe open, and the setup would wait out its
  // timeout (tests/serve-pipes.spec.ts).
  const output = path.join(run, "serve.out");
  const fd = fs.openSync(output, "w");
  // the browser link's pings and endings go to core.log, for a failure of a shared tab
  const env = { ...cliEnv(state), PINRAIL_LOG: process.env.PINRAIL_LOG ?? "info,pinrail_core::browser_link=trace" };
  const serve = spawnSync(cli, ["serve"], { env, stdio: ["ignore", fd, fd], timeout: 120_000 });
  fs.closeSync(fd);
  if (serve.error || serve.status !== 0) {
    throw new Error(`pinrail serve failed (${serve.error ?? serve.status}):\n${fs.readFileSync(output, "utf8")}`);
  }

  // One install per test plugin, the way a person installs one: hello is
  // linked, so it is served from its folder, and sampler is copied into the
  // store.
  const install = (name: string, args: string[], timeout: number) => {
    const dir = path.join(root, "plugins", name);
    const done = spawnSync(cli, ["plugins", "install", dir, ...args], {
      env: cliEnv(state),
      encoding: "utf8",
      timeout,
    });
    if (done.status !== 0) throw new Error(`pinrail plugins install ${name} failed:\n${done.stdout}\n${done.stderr}`);
  };
  install("hello", ["--link"], 120_000);
  install("sampler", [], 120_000);

  // the official plugins the tests use, installed by name as a person would
  for (const name of ["list", "feedback"]) {
    const done = spawnSync(cli, ["plugins", "install", name], {
      cwd: run,
      env: cliEnv(state),
      encoding: "utf8",
      timeout: 120_000,
    });
    if (done.status !== 0) throw new Error(`pinrail plugins install ${name} failed:\n${done.stdout}\n${done.stderr}`);
  }
}
