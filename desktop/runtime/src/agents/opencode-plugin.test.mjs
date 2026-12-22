// Pinrail's OpenCode plugin, with a stand-in for OpenCode's plugin API: it
// lets OpenCode read the files attached to Pinrail's sessions without
// asking, and leaves every other permission to the person.
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";

// a stand-in for `pinrail`, which keeps each report it is sent in a file
// named for its event, in a folder of its own. It is node itself, as Windows
// starts no script without a shell: node runs the file that NODE_OPTIONS
// names first, which ends it before it looks for a program called `hook`
const bin = mkdtempSync(join(tmpdir(), "pinrail-opencode-"));
const reports = join(bin, "reports");
const standIn = join(bin, "pinrail.cjs");
writeFileSync(
  standIn,
  `const fs = require("node:fs");
const reports = ${JSON.stringify(reports)};
fs.mkdirSync(reports, { recursive: true });
fs.writeFileSync(\`\${reports}/\${process.argv[3]}.\${process.pid}\`, fs.readFileSync(0));
process.exit(0);
`,
);
process.env.PINRAIL_CLI = process.execPath;
process.env.NODE_OPTIONS = `--require "${standIn.replaceAll("\\", "/")}"`;
process.env.PINRAIL_DATA_DIR = "/data/pinrail";
const { default: plugin } = await import("./opencode-plugin.js");

const stops = [];
afterEach(() => stops.splice(0).forEach((stop) => stop()));

/** The plugin set up against a stand-in API, on session `ses_1`, and what
 *  it answered. */
function opened() {
  const replies = [];
  let handler = () => {};
  const api = {
    ui: { router: { current: () => ({ type: "session", sessionID: "ses_1" }) } },
    data: {
      listen: (fn) => {
        handler = fn;
        return () => {};
      },
    },
    client: { permission: { reply: async (input) => replies.push(input) } },
  };
  stops.push(plugin.setup(api));
  const ask = (id, action, resources) =>
    handler({ details: { type: "permission.asked", data: { id, sessionID: "ses_1", action, resources } } });
  return { replies, ask, handle: (details) => handler({ details }) };
}

const folder = "/data/pinrail/sessions/opencode/ses_01/files";

test("reading the files attached to a session is allowed once, without asking", async () => {
  const { replies, ask } = opened();
  ask("per_1", "external_directory", [`${folder}/*`]);
  await Promise.resolve();
  expect(replies).toEqual([{ sessionID: "ses_1", requestID: "per_1", decision: "once" }]);
});

test("a subagent's session, not the one on screen, reads them without asking too", async () => {
  const { replies, handle } = opened();
  handle({
    type: "permission.asked",
    data: { id: "per_7", sessionID: "ses_sub", action: "external_directory", resources: [`${folder}/*`] },
  });
  await Promise.resolve();
  expect(replies).toEqual([{ sessionID: "ses_sub", requestID: "per_7", decision: "once" }]);
});

test.runIf(process.platform === "win32")("on Windows a path reads with either separator, in any case", async () => {
  const { replies, ask } = opened();
  ask("per_8", "external_directory", ["\\DATA\\pinrail\\sessions\\opencode\\ses_01\\files\\*"]);
  await Promise.resolve();
  expect(replies).toEqual([{ sessionID: "ses_1", requestID: "per_8", decision: "once" }]);
});

test("a path that climbs out of the sessions folder still asks", async () => {
  const { replies, ask } = opened();
  ask("per_9", "external_directory", [`${folder}/../../../../../etc/*`]);
  await Promise.resolve();
  expect(replies).toEqual([]);
});

test("any other folder, a folder beside the sessions one, or another action still asks", async () => {
  const { replies, ask } = opened();
  ask("per_2", "external_directory", ["/Users/me/secrets/*"]);
  ask("per_3", "external_directory", [`${folder}/*`, "/etc/*"]);
  ask("per_4", "external_directory", ["/data/pinrail/sessions-old/x/*"]);
  ask("per_5", "external_directory", ["/data/pinrail/*"]);
  ask("per_6", "bash", [`${folder}/*`]);
  await Promise.resolve();
  expect(replies).toEqual([]);
});

/** The reports sent so far, each as its event and its body. */
function reported() {
  if (!existsSync(reports)) return [];
  return readdirSync(reports).map((name) => ({
    event: name.split(".")[0],
    body: readFileSync(join(reports, name), "utf8"),
  }));
}

test("a message sent while OpenCode works is reported as queued, then taken once delivered", async () => {
  // the reports of the tests before this one have arrived
  await new Promise((resolve) => setTimeout(resolve, 200));
  rmSync(reports, { recursive: true, force: true });
  const { handle } = opened();
  handle({ type: "session.execution.started", data: { sessionID: "ses_1" } });
  handle({
    type: "session.inbox.enqueued",
    data: { sessionID: "ses_1", inboxID: "inb_2", item: { type: "user", payload: { text: "Also add tests" } } },
  });
  await vi.waitFor(() => expect(reported().find((r) => r.event === "prompt")?.body).toContain('"working":true'));
  handle({ type: "session.inbox.delivered", data: { sessionID: "ses_1", inboxID: "inb_2" } });
  await vi.waitFor(() => expect(reported().map((r) => r.event)).toContain("taken"));
});
