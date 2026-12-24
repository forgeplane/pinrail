// The repository a session is listed under, as the commands an agent runs
// report it: a clone nested in the checkout the agent works in does not
// take the session.

import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { listPayload, pinrailJson, tmpFile } from "../helpers/pinrail";
import { scratch } from "../helpers/scratch";
import { loadState } from "../helpers/state";

let count = 0;

/** A checkout in `dir`, whose remote names a repository of its own. */
function checkout(dir: string): string {
  const repo = `e2e/nested-${Date.now()}-${count++}`;
  fs.mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["remote", "add", "origin", `git@github.com:${repo}.git`], { cwd: dir });
  return repo;
}

/** The repository the session named `name` by its agent is listed under. */
async function repoOf(name: string) {
  const { sessions } = await (await fetch(`${loadState().url}/api/v1/sessions`)).json();
  return sessions.find((s: any) => s.agent_session === name)?.repo;
}

test("commands from a clone nested in the checkout leave the session where it is", async () => {
  const dir = scratch("pinrail-nested-");
  const repo = checkout(dir);
  const clone = path.join(dir, "vendor", "lib");
  const cloned = checkout(clone);
  const name = `s-${repo}`;
  const env = { CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: name };
  pinrailJson(["status", "--start", "Work on the app"], { cwd: dir, env });

  pinrailJson(["status", "Running its tests"], { cwd: clone, env });
  expect(await repoOf(name)).toBe(repo);
  const payload = tmpFile("payload.json", JSON.stringify(listPayload));
  const review = pinrailJson(["submit", "list", "--title", "t", "--data", payload], { cwd: clone, env });
  expect(review.origin.repo).toBe(repo);
  expect(pinrailJson(["items", "add", "Fix it"], { cwd: clone, env }).repo).toBe(repo);
  const listed = await (await fetch(`${loadState().url}/api/v1/projects`)).text();
  expect(listed).toContain(repo);
  expect(listed).not.toContain(cloned);

  // named by the agent, the clone is where it works from then on
  pinrailJson(["status", "Fixing the library", "--origin", `repo=${cloned}`], { cwd: clone, env });
  pinrailJson(["status", "Testing the library"], { cwd: clone, env });
  expect(await repoOf(name)).toBe(cloned);
});
