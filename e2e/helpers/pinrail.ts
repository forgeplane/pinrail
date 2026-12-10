import { execFile, spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cliEnv, loadState } from "./state";
import { scratch } from "./scratch";

export type Run = { code: number | null; stdout: string; stderr: string };

// the CLI runs outside any git checkout, so no review takes this
// repository's origin and stderr carries only what a test expects
const cwd = os.tmpdir();

/** The arguments and env for a run: JSON, unless the test asks for the
 * markdown an agent reads with `--markdown`, which is taken out. */
function invocation(args: string[]) {
  const env = cliEnv(loadState());
  if (!args.includes("--markdown")) return { args, env };
  const { PINRAIL_JSON: _json, ...rest } = env;
  return { args: args.filter((a) => a !== "--markdown"), env: rest };
}

/** Runs the CLI to completion, with `env` added to its environment. */
export function pinrail(args: string[], opts: { input?: string; env?: NodeJS.ProcessEnv; cwd?: string } = {}): Run {
  const state = loadState();
  const run = invocation(args);
  const env = { ...run.env, ...opts.env };
  // The output goes to files, not pipes. On Windows, a server the command
  // starts can inherit a pipe and keep the run waiting until the server exits.
  const dir = scratch("pinrail-run-");
  const out = path.join(dir, "stdout");
  const err = path.join(dir, "stderr");
  const stdout = fs.openSync(out, "w");
  const stderr = fs.openSync(err, "w");
  // a command that does not finish fails its test, instead of blocking the worker
  const r = spawnSync(state.cli, run.args, {
    cwd: opts.cwd ?? cwd,
    env,
    input: opts.input,
    stdio: ["pipe", stdout, stderr],
    timeout: 90_000,
  });
  fs.closeSync(stdout);
  fs.closeSync(stderr);
  if (r.error) throw r.error;
  return { code: r.status, stdout: fs.readFileSync(out, "utf8"), stderr: fs.readFileSync(err, "utf8") };
}

/** Runs the CLI and parses its stdout as JSON, failing loudly otherwise. */
export function pinrailJson(args: string[], opts: { input?: string; env?: NodeJS.ProcessEnv; cwd?: string } = {}): any {
  const r = pinrail(args, opts);
  if (r.code !== 0) throw new Error(`pinrail ${args.join(" ")} exited ${r.code}\n${r.stderr}`);
  return JSON.parse(r.stdout);
}

export type Waiter = {
  proc: ChildProcess;
  /** the review id, parsed from the "review r_…: url" line on stderr */
  reviewId: Promise<string>;
  done: Promise<Run>;
};

/** Starts `pinrail submit … --wait` (or `pinrail wait`) in the background. */
export function startWaiter(args: string[], env: NodeJS.ProcessEnv = {}): Waiter {
  const state = loadState();
  const run = invocation(args);
  const proc = spawn(state.cli, run.args, { cwd, env: { ...run.env, ...env } });
  let stdout = "";
  let stderr = "";
  proc.stdout!.on("data", (d) => (stdout += d));
  // `submit` announces the review on stderr; `wait` already knows it
  const reviewId = new Promise<string>((resolve, reject) => {
    if (args[0] !== "submit") return resolve(args[1]);
    proc.stderr!.on("data", (d) => {
      stderr += d;
      const m = stderr.match(/review (r_[0-9A-Z]+) submitted/);
      if (m) resolve(m[1]);
    });
    // a submit refused or crashed says why, rather than the test timing out
    proc.on("close", (code) => reject(new Error(`submit exited ${code} without a review:\n${stderr}`)));
  });
  if (args[0] !== "submit") proc.stderr!.on("data", (d) => (stderr += d));
  // "close", not "exit": a child's output can still be arriving when it exits,
  // and a waiter's whole answer is on stdout
  const done = new Promise<Run>((resolve) => proc.on("close", (code) => resolve({ code, stdout, stderr })));
  return { proc, reviewId, done };
}

export function tmpFile(name: string, content: string): string {
  const dir = scratch("pinrail-e2e-");
  const file = path.join(dir, name);
  fs.writeFileSync(file, content);
  return file;
}

export const listPayload = {
  summary: "Two proposals from **round 1**.",
  groups: [
    {
      title: "lib/acme/tickets.ex",
      items: [
        {
          id: 1,
          severity: "major",
          title: "do_save dedups without reversing",
          body: "Reverse after dedup.",
          meta: { line: 149 },
        },
        { id: 2, severity: "minor", title: "moduledoc typo" },
      ],
    },
  ],
};

export function submitListReview(title: string, extra: string[] = [], env: NodeJS.ProcessEnv = {}): Waiter {
  const payload = tmpFile("payload.json", JSON.stringify(listPayload));
  return startWaiter(
    [
      "submit",
      "list",
      "--title",
      title,
      "--origin",
      "repo=acme,workflow=review,ref=42",
      "--data",
      payload,
      "--wait",
      ...extra,
    ],
    env,
  );
}

export function reviewUrl(id: string): string {
  return `${loadState().url}/reviews/${id}`;
}

/**
 * Runs the CLI without blocking the test, and parses its JSON. A page
 * loads only while Playwright can answer the browser, so a command that
 * waits for a load cannot hold up the test's process as `pinrail` does.
 */
export function pinrailWhileLoading(args: string[], env: NodeJS.ProcessEnv): Promise<any> {
  return new Promise((resolve, reject) => {
    execFile(loadState().cli, args, { cwd: os.tmpdir(), env: { ...cliEnv(), ...env } }, (error, stdout, stderr) => {
      if (error) reject(new Error(`pinrail ${args.join(" ")} failed: ${stderr}`));
      else resolve(JSON.parse(stdout));
    });
  });
}
