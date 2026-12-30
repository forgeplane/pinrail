import type { FullConfig } from "@playwright/test";
import { execFileSync, spawn, type SpawnOptions } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { stayAwake } from "./awake";
import { cliEnv, coresPerWorker, root, saveState, stateDir, type State } from "./state";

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

type Ran = { status: number | null; error?: Error; stdout: string; stderr: string };

/** Runs `command` to its end, as spawnSync does, without blocking, so that
 *  several cores start at once. */
function runAsync(command: string, args: string[], options: SpawnOptions & { timeout: number }): Promise<Ran> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], ...options });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.stderr?.on("data", (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill(), options.timeout);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ status: null, error, stdout, stderr });
    });
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
  });
}

function buildCli(): string {
  const cli = process.env.PINRAIL_CLI ?? path.join(root, "target", "dev-cli", `pinrail${exe}`);
  if (!process.env.PINRAIL_CLI) {
    console.log("e2e: building the CLI");
    execFileSync("cargo", ["build", "--quiet", "-p", "pinrail", "--profile", "dev-cli"], {
      cwd: root,
      stdio: "inherit",
    });
  }
  if (!fs.existsSync(cli)) throw new Error(`CLI binary not found at ${cli}`);
  return cli;
}

/** The desktop app, which the CLI starts headless as the server. */
function buildDesktop(): string {
  const bin = process.env.PINRAIL_DESKTOP_BIN ?? path.join(root, "target", "debug", `Pinrail${exe}`);
  if (!process.env.PINRAIL_DESKTOP_BIN) {
    console.log("e2e: building the desktop app");
    execFileSync("cargo", ["build", "--quiet", "-p", "pinrail-desktop"], {
      cwd: root,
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

export default async function globalSetup(config: FullConfig) {
  stayAwake();
  const cli = buildCli();
  const desktopBin = buildDesktop();
  pruneRuns();
  const run = path.join(stateDir, `run-${Date.now()}`);
  if (!coresPerWorker) {
    saveState(await startCore(cli, desktopBin, run));
    return;
  }
  // a core for each worker, started at once
  const cores = await Promise.all(
    Array.from({ length: config.workers }, (_, worker) =>
      startCore(cli, desktopBin, path.join(run, `worker-${worker}`)),
    ),
  );
  cores.forEach((state, worker) => saveState(state, worker));
}

/** A headless core on a free port, with its data in `run`, and the test
 *  plugins installed. */
async function startCore(cli: string, desktopBin: string, run: string): Promise<State> {
  const port = await freePort();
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

  console.log(`e2e: starting the server on ${state.url} (data in ${run})`);
  // The output goes to a file, not a pipe: on Windows the server the
  // command starts can hold a pipe open, and the setup would wait out its
  // timeout (tests/serve-pipes.spec.ts).
  const output = path.join(run, "serve.out");
  const fd = fs.openSync(output, "w");
  // the browser link's pings and endings go to core.log, for a failure of a shared tab
  const env = { ...cliEnv(state), PINRAIL_LOG: process.env.PINRAIL_LOG ?? "info,pinrail_core::browser_link=trace" };
  const serve = await runAsync(cli, ["serve"], { env, stdio: ["ignore", fd, fd], timeout: 120_000 });
  fs.closeSync(fd);
  if (serve.error || serve.status !== 0) {
    throw new Error(`pinrail serve failed (${serve.error ?? serve.status}):\n${fs.readFileSync(output, "utf8")}`);
  }

  // One install per test plugin, the way a person installs one: hello is
  // linked, so it is served from its folder, and sampler is copied into the
  // store.
  const install = async (name: string, args: string[], timeout: number) => {
    const dir = path.join(root, "plugins", name);
    const done = await runAsync(cli, ["plugins", "install", dir, ...args], { env: cliEnv(state), timeout });
    if (done.status !== 0) throw new Error(`pinrail plugins install ${name} failed:\n${done.stdout}\n${done.stderr}`);
  };
  await install("hello", ["--link"], 120_000);
  await install("sampler", [], 120_000);

  // the official plugins the tests use, installed by name as a person would
  for (const name of ["list", "feedback"]) {
    const done = await runAsync(cli, ["plugins", "install", name], { cwd: run, env: cliEnv(state), timeout: 120_000 });
    if (done.status !== 0) throw new Error(`pinrail plugins install ${name} failed:\n${done.stdout}\n${done.stderr}`);
  }
  return state;
}
