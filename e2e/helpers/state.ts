import fs from "node:fs";
import path from "node:path";

export const root = path.resolve(__dirname, "..", "..");
export const stateDir = path.resolve(__dirname, "..", ".state");
const stateFile = path.join(stateDir, "current.json");

/** The person token the server takes, for a test that acts as the app's window. */
export const personToken = "e2e-person-token";
const personTokenFile = path.join(stateDir, "person-token");

export type State = {
  url: string;
  port: number;
  cli: string;
  dataDir: string;
  configDir: string;
  /** the desktop app's binary, run headless as the server */
  desktopBin: string;
};

/** Whether each worker has a core of its own, as the extension suite's
 *  config sets, rather than one core for the whole run. */
export const coresPerWorker = process.env.E2E_CORE_PER_WORKER === "1";

/** The file of the core of `worker`, or of the run's one core. */
const stateFileOf = (worker?: number) =>
  worker === undefined ? stateFile : path.join(stateDir, `current-${worker}.json`);

export function saveState(state: State, worker?: number) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(stateFileOf(worker), JSON.stringify(state, null, 2));
}

/** The core of this worker, or of the run when there is one, or of `worker`. */
export function loadState(worker?: number): State {
  const index = worker ?? (coresPerWorker ? Number(process.env.TEST_PARALLEL_INDEX ?? 0) : undefined);
  return JSON.parse(fs.readFileSync(stateFileOf(index), "utf8"));
}

/** The env the CLI needs to find (and start) this run's server. */
/** The variables by which the CLI recognises an agent and its session. The
 * agent that runs the tests is not the one the tests are about, so they
 * are cleared; a test that needs one sets it. */
const AGENT_VARS = [
  "AI_AGENT",
  "AGENT",
  "CLAUDECODE",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_SESSION_ID",
  "CODEX_THREAD_ID",
  "CODEX_SANDBOX",
  "CODEX_CI",
  "CODEX_SESSION_ID",
  "CURSOR_AGENT",
  "ANTIGRAVITY_AGENT",
  "ANTIGRAVITY_CONVERSATION_ID",
  "OPENCODE",
  "OPENCODE_PID",
  "OPENCODE_CLIENT",
  "OPENCODE_SESSION_ID",
  "GROK_AGENT",
  "GROK_SESSION_ID",
];

export function cliEnv(state: State = loadState()): NodeJS.ProcessEnv {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(personTokenFile, personToken, { mode: 0o600 });
  const inherited = { ...process.env };
  for (const name of AGENT_VARS) delete inherited[name];
  const env: NodeJS.ProcessEnv = {
    ...inherited,
    PINRAIL_DATA_DIR: state.dataDir,
    PINRAIL_CONFIG_DIR: state.configDir,
    PINRAIL_PORT: String(state.port),
    PINRAIL_URL: undefined,
    // JSON, as a script reads it; a test of the markdown passes `--markdown`
    PINRAIL_JSON: "1",
    // the SDK views load from /sdk/v1, as the shell's build writes it,
    // with its markdown parser and icons
    PINRAIL_SDK_DIR: path.join(root, "desktop", "app", "sdk", "v1"),
    // run by sh, or by cmd on Windows, which has no exec
    PINRAIL_SERVER_CMD: `${process.platform === "win32" ? "" : "exec "}"${state.desktopBin}" --headless --port ${state.port} --data-dir "${state.dataDir}" --person-token-file "${personTokenFile}"`,
  };
  return env;
}

export function serverPid(state: State = loadState()): number | null {
  try {
    return JSON.parse(fs.readFileSync(path.join(state.dataDir, "server.json"), "utf8")).pid ?? null;
  } catch {
    return null;
  }
}
