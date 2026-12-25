// What to photograph. A scene gets the page (in one theme, clock frozen),
// the app, the seeded review ids by fixture key, and `shot(name, target?,
// options?)`, which saves <name>-<theme>.png. The plugin scenes show a
// decision under way: verdicts given, a note or a comment half written, and
// save the plugin's view alone as <name>-view as well, for the website.
// `site: true` marks the shots the landing pages use, in both themes.

import { execFileSync, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { NOW } from "./app.mjs";

/** Opens a review and waits for its plugin's view to draw. */
async function openReview(page, app, id) {
  await page.goto(`${app.ui}/#/reviews/${id}`);
  const frame = page.frameLocator("#plugin-frame");
  await frame.locator("body").waitFor();
  await page.waitForTimeout(700);
  return frame;
}

const settle = (page, ms = 350) => page.waitForTimeout(ms);

/** Waits until the inbox lists its notifications: a review that waits, or
 *  any other row. */
const inboxRows = (page) => page.locator('[data-testid="review-row"], [data-testid="update-row"]').first().waitFor();

/** A section's button in the settings dialog's rail, such as "Plugins". */
const settingsSection = (page, name) =>
  page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name, exact: true });

/** A port nothing listens on. */
const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** The agents Settings › Agents lists, as the desktop app reports them. */
const AGENTS = [
  ["claude", "Claude Code", true, ".claude/skills", "connected", [], ["hooks", ".claude/settings.json"]],
  ["codex", "Codex", true, ".codex/skills", "absent", [], ["hooks", ".codex/hooks.json"]],
  ["cursor", "Cursor", true, ".cursor/skills", "connected", [], ["hooks", ".cursor/hooks.json"]],
  [
    "antigravity",
    "Antigravity CLI",
    false,
    ".gemini/antigravity-cli/skills",
    "absent",
    [],
    ["hooks", ".gemini/config/hooks.json"],
  ],
  [
    "opencode",
    "OpenCode",
    true,
    ".config/opencode/skills",
    "connected",
    ["Claude Code"],
    ["plugin", ".config/opencode/cli.json"],
  ],
  [
    "grok",
    "Grok CLI",
    false,
    ".grok/skills",
    "absent",
    ["Claude Code", "Cursor"],
    ["hooks", ".grok/hooks/pinrail.json"],
  ],
].map(([id, name, found, skills, state, also_reads, [kind, file]]) => ({
  id,
  name,
  found,
  skill: `/Users/you/${skills}/pinrail/SKILL.md`,
  state,
  skill_state: state,
  also_reads,
  // what connecting installs for the agent's status, and that Pinrail starts it
  integration: { kind, file: `/Users/you/${file}`, state: state === "connected" ? "current" : "absent" },
  starts: true,
}));

/** The agents the setup's screens show, under the ids the app knows them
 *  by, so that the last screen finds the one Pinrail can start. */
const SETUP_AGENTS = AGENTS.filter((a) => a.found).map((a) => ({
  ...a,
  id: a.id === "claude" ? "claude-code" : a.id,
  state: "absent",
  skill_state: "absent",
  integration: { ...a.integration, state: "absent" },
}));

/** Writes a note on a code review proposal, opening the field when a verdict did not. */
async function note(f, id, text) {
  if (!(await f.locator(`[data-note-ta="${id}"]`).count()))
    await f.locator(`[data-act="open-note"][data-id="${id}"]`).click();
  await f.locator(`[data-note-ta="${id}"]`).fill(text);
}

/** Closes a change map's diff drawer, which a scene before may have left
 *  open: the plugin keeps it as a setting. */
async function closeDiff(f) {
  const hide = f.getByRole("button", { name: "Hide the diff" });
  if (await hide.count()) await hide.click();
}

/** The blog post's sample change, submitted once per run as an agent would,
 *  with its screenshots. Returns the review's id. */
let blogReviewId = null;
async function blogReview(app) {
  if (blogReviewId) return blogReviewId;
  const dir = path.join(app.root, "agent-docs", "blog-code-reviews", "sample");
  const sample = JSON.parse(fs.readFileSync(path.join(dir, "report-exports.json"), "utf8"));
  const attachments = {};
  for (const [name, entry] of Object.entries(sample.attachments)) {
    const bytes = fs.readFileSync(path.join(dir, entry.path));
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    const res = await fetch(`${app.core}/api/v1/attachments/${sha256}`, {
      method: "PUT",
      headers: { "content-type": "application/octet-stream" },
      body: bytes,
    });
    if (!res.ok) throw new Error(`uploading ${name}: ${res.status}`);
    attachments[name] = { sha256, size: bytes.length, media_type: entry.media_type };
  }
  const review = await app.api("POST", "/api/v1/reviews", {
    plugin: "change-map",
    title: sample.title,
    origin: { repo: "acme/helpdesk", workflow: "pull-request", ref: "131" },
    requested_by: "claude",
    payload: sample.payload,
    attachments,
  });
  blogReviewId = review.id;
  return blogReviewId;
}

/** A What's new picture is the whole window at this size, the shape of the dialog's picture. */
const card = (page) => page.setViewportSize({ width: 1180, height: 576 });

/** Runs `fn` with two projects of several repositories, then deletes them. */
async function withProjects(app, fn) {
  // none left from an earlier run
  for (const { id } of (await app.api("GET", "/api/v1/projects")).projects)
    await app.api("DELETE", `/api/v1/projects/${id}`);
  const made = [];
  for (const data of [
    {
      name: "Northwind",
      description: "The shop, its API and its infrastructure",
      color: "blue",
      repos: ["northwind/api", "northwind/web-app", "northwind/infra"],
    },
    { name: "Acme", color: "orange", repos: ["acme/api", "acme/web", "acme/helpdesk"] },
  ])
    made.push((await app.api("POST", "/api/v1/projects", data)).id);
  try {
    await fn();
  } finally {
    for (const id of made) await app.api("DELETE", `/api/v1/projects/${id}`);
  }
}

/** Runs `fn` with the projects of `withProjects`, Northwind in a Work
 *  workspace and the rest in Personal, and Work selected. */
async function withWorkspaces(app, fn) {
  await withProjects(app, async () => {
    const { workspaces } = await app.api("GET", "/api/v1/workspaces");
    const personal = workspaces[0].id;
    for (const w of workspaces.slice(1)) await app.api("DELETE", `/api/v1/workspaces/${w.id}?move_to=${personal}`);
    const work = (await app.api("POST", "/api/v1/workspaces", { name: "Work", color: "blue" })).id;
    const { projects } = await app.api("GET", "/api/v1/projects");
    const northwind = projects.find((p) => p.name === "Northwind").id;
    await app.api("PUT", `/api/v1/projects/${northwind}/workspace`, { workspace_id: work });
    await app.api("PATCH", "/api/v1/settings", { workspaces: { selected: work } });
    try {
      await fn();
    } finally {
      await app.api("PATCH", "/api/v1/settings", { workspaces: { selected: "all" } });
      await app.api("DELETE", `/api/v1/workspaces/${work}?move_to=${personal}`);
    }
  });
}

/** Opens the workspace switcher's menu on the inbox. */
async function openSwitcher(page, app) {
  await page.goto(`${app.ui}/#/`);
  await inboxRows(page);
  await page.getByRole("button", { name: /^Workspace: Work/ }).click();
  await page.getByRole("menuitem", { name: /^Personal/ }).waitFor();
  await page.mouse.move(5, 570);
  await settle(page, 500);
}

/** Sessions in each state, as their agents' hooks report them from the
 *  person's own terminals: the last report decides the state. They share a
 *  repository, which their scene narrows the sidebar to. */
const REPORTED_SESSIONS = [
  {
    agent: "claude-code",
    id: "2d6f0b7a-41c9-4e58-b3a2-9f1e7c5d8046",
    title: "Add cursor pagination to the orders endpoint",
    origin: { repo: "acme/api", ref: "orders-pagination", folder: "/Users/maya/code/acme-api" },
    reports: [
      { event: "started" },
      {
        event: "prompt",
        detail: {
          prompt: "Page the orders endpoint with a cursor instead of an offset, and keep the old parameter working.",
        },
      },
    ],
    statuses: [
      { text: "Reading the orders routes" },
      {
        kind: "note",
        text: "The endpoint pages with `offset`, which gets slow past a few thousand orders. I am adding a `cursor` parameter on `(created_at, id)` and keeping `offset` as it is, so no client has to change.",
      },
      { text: "Running the tests" },
    ],
  },
  {
    agent: "codex",
    id: "019a4f1e-52c7-7b30-9a6d-3e8c1f20b7a4",
    title: "Fix the flaky checkout test",
    origin: { repo: "acme/api", ref: "flaky-checkout", folder: "/Users/maya/code/acme-api" },
    reports: [
      { event: "started" },
      {
        event: "prompt",
        detail: { prompt: "The checkout test fails about one run in five. Find out why and fix it." },
      },
      { event: "needs_input", wait: "permission", detail: { tool: "Bash", summary: "npm run test:e2e -- checkout" } },
    ],
  },
  {
    agent: "claude-code",
    id: "5b2e8c14-9a07-4d63-8f1b-7c3d0e6a2f95",
    title: "Upgrade the HTTP client",
    origin: { repo: "acme/api", ref: "http-client", folder: "/Users/maya/code/acme-api" },
    reports: [
      { event: "started" },
      {
        event: "prompt",
        detail: { prompt: "Upgrade the HTTP client to its latest minor version." },
      },
      {
        event: "turn_ended",
        end: "done",
        detail: { reply: "The client is upgraded, and the whole suite passes." },
      },
    ],
  },
  {
    agent: "opencode",
    id: "ses_8f2c41d07b9e4a65",
    title: "Document the export endpoints",
    origin: { repo: "acme/api", ref: "export-docs", folder: "/Users/maya/code/acme-api" },
    // a finished turn the person has looked at
    seen: true,
    reports: [
      { event: "started" },
      { event: "prompt", detail: { prompt: "Write the reference for the export endpoints." } },
      { event: "turn_ended", end: "done", detail: { reply: "The reference is in `docs/exports.md`." } },
    ],
  },
  {
    agent: "cursor",
    id: "c7d90a3e-1f48-4b26-a5e9-08b6d2f47c13",
    title: "Rename the billing module",
    origin: { repo: "acme/api", ref: "billing-rename", folder: "/Users/maya/code/acme-api" },
    reports: [
      { event: "started" },
      { event: "prompt", detail: { prompt: "Rename the billing module to invoicing." } },
      { event: "ended" },
    ],
  },
];

/** A session with everything a session holds, in the same repository: two
 *  work items, a stage it finished and the one it is on, statuses, a note
 *  with a chart, and a question and a review that wait for the person. */
const FULL_SESSION = {
  agent: "claude-code",
  id: "8a4c2e91-6b0d-4f37-9c58-1e7d3a5f0b62",
  origin: { repo: "acme/api", ref: "export-limits", folder: "/Users/maya/code/acme-api" },
};

/** Sends what FULL_SESSION's agent sent, in order, as the pinrail command
 *  does. Returns the session, and the reviews and work items to delete. */
async function fullSession(app) {
  const { agent, id, origin } = FULL_SESSION;
  const route = `/api/v1/sessions/${agent}/${id}`;
  const as = { by: agent, session: id };
  const status = (text, kind) => app.api("POST", `${route}/status`, { text, origin, ...(kind ? { kind } : {}) });
  const report = (body) => app.api("POST", `${route}/reports`, { ...body, origin });
  const made = { reviews: [], items: [] };

  await report({ event: "started" });
  for (const [title, body] of [
    [
      "Limit exports for each API key",
      "A key may start 100 exports a minute. An export over the limit gets a `429` with `Retry-After`.",
    ],
    ["Document the export limits", "Say in the API reference what the limit is and how a client should wait."],
  ]) {
    const item = await app.api("POST", "/api/v1/items", { repo: origin.repo, title, body, ...as }, "cli");
    await app.api("PATCH", `/api/v1/items/${item.key}`, { claim: "claim", ...as }, "cli");
    made.items.push(item.key);
  }

  await status("Plan the export limits", "start");
  await report({
    event: "prompt",
    detail: {
      prompt: "Limit exports to 100 a minute for each API key, and answer 429 with Retry-After when a key goes over.",
    },
  });
  await status("Reading the export routes");
  await status("Planned a token bucket for each key, in the middleware", "done");

  await status("Limit exports for each API key", "start");
  await status("Adding a token bucket for each key");
  const chart = fs.readFileSync(path.join(app.root, "e2e", "screenshots", "fixtures", "assets", "export-rates.png"));
  const sha256 = crypto.createHash("sha256").update(chart).digest("hex");
  const uploaded = await fetch(`${app.core}/api/v1/attachments/${sha256}`, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream" },
    body: chart,
  });
  if (!uploaded.ok) throw new Error(`uploading the chart: ${uploaded.status}`);
  await app.api("POST", `${route}/status`, {
    kind: "note",
    text: "I replayed yesterday's exports of the busiest key against the limiter. Its two bursts are held at 100 a minute, and the exports under the limit are untouched.\n\n![Exports a minute, before and with the limit](attachment:export-rates.png)",
    origin,
    attachments: { "export-rates.png": { sha256, size: chart.length, media_type: "image/png" } },
  });
  for (const review of [
    {
      kind: "question",
      title: "Should internal keys have a higher limit?",
      payload: {
        questions: [
          {
            id: "q1",
            question: "Should internal keys have a higher limit?",
            answer: "choice",
            choices: ["The same 100 a minute", "600 a minute", "No limit"],
            recommended: "600 a minute",
            context: "The nightly billing job starts about **300** exports a minute with an internal key.",
          },
        ],
      },
    },
    {
      plugin: "list",
      title: "Check the limiter before the pull request",
      payload: {
        summary: "Three things to confirm before I open the pull request.",
        groups: [
          {
            title: "Before the pull request",
            items: [
              { id: 1, title: "429 answers carry Retry-After in seconds" },
              { id: 2, title: "The limit counts exports started, not rows exported" },
              { id: 3, title: "A key's bucket is kept in Redis, so every server shares it" },
            ],
          },
        ],
      },
    },
  ]) {
    const sent = await app.api("POST", "/api/v1/reviews", {
      ...review,
      origin,
      requested_by: agent,
      session: id,
      items: [made.items[0]],
    });
    made.reviews.push(sent.id);
  }
  return made;
}

/** The folder the stand-in agent runs in: outside this checkout, so that
 *  the app shows it under no repository and branch of the person's. */
const RUN_FOLDER = path.join(os.tmpdir(), "pinrail-screenshots", "acme-api");

/**
 * Runs `fn` with a session whose agent Pinrail runs in its terminal host,
 * then deletes the session, which stops the agent. The agent is the stand-in
 * in stand-in/, which the run's login shell finds in place of any agent on
 * this computer: it prints what an agent at work prints, and reports in its
 * terminal that it works. `fn` gets the session. An agent runs now, not at
 * the fixed moment of the other scenes, so the page's clock is set a few
 * minutes on for as long as the session shows.
 */
async function withRunningAgent(page, app, fn) {
  await page.clock.setFixedTime(Date.now() + 9 * 60_000);
  let started = null;
  try {
    for (const end = Date.now() + 60_000; (await app.api("GET", "/api/v1/runtime")).state !== "ready";) {
      if (Date.now() > end) throw new Error("the terminal host did not start");
      await new Promise((r) => setTimeout(r, 250));
    }
    fs.mkdirSync(RUN_FOLDER, { recursive: true });
    const folder = RUN_FOLDER;
    started = await app.api("POST", "/api/v1/runs", {
      host: "local",
      agent: "claude-code",
      folder,
      cols: 100,
      rows: 30,
    });
    const { session } = started;
    const route = `/api/v1/sessions/${session.agent}/${session.agent_session}`;
    const origin = { repo: "acme/api", ref: "export-limits", folder: "/Users/maya/code/acme-api" };
    const status = (text, kind) => app.api("POST", `${route}/status`, { text, origin, ...(kind ? { kind } : {}) });
    await app.api("POST", `${route}/reports`, {
      event: "prompt",
      origin,
      detail: {
        prompt: "Limit exports to 100 a minute for each API key, and answer 429 with Retry-After when a key goes over.",
      },
    });
    await status("Limit exports for each API key", "start");
    await status("Adding a token bucket for each key");
    await status(
      "The export route had no limit of its own. I added a token bucket for each API key in `src/middleware/rate-limit.ts` and applied it to `/v1/exports` only, so the other routes keep the limits they have.",
      "note",
    );
    await status("Running the tests");
    await fn(session);
  } finally {
    if (started) {
      await app.api("DELETE", `/api/v1/sessions/${started.session.agent}/${started.session.id}`).catch(() => {});
    }
    await page.clock.setFixedTime(NOW);
  }
}

/**
 * The folder of the terminals a scene opens: a small repository with
 * uncommitted changes, made again for each run, and a log to follow.
 */
function terminalFolder() {
  const folder = path.join(os.tmpdir(), "pinrail-screenshots", "terminals", "acme-api");
  const write = (file, lines) => {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    fs.writeFileSync(path.join(folder, file), `${lines.join("\n")}\n`);
  };
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=Maya", "-c", "user.email=maya@example.com", ...args], {
      cwd: folder,
      stdio: "ignore",
      env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
    });
  const lines = (n, text) => Array.from({ length: n }, (_, i) => `// ${text} ${i + 1}`);
  fs.rmSync(folder, { recursive: true, force: true });
  write("src/routes/exports.ts", lines(84, "exports"));
  write("src/middleware/rate-limit.ts", lines(20, "limit"));
  write(".gitignore", ["log"]);
  write("log/development.log", ["GET /v1/exports 200 in 12 ms", "GET /v1/exports 429 in 1 ms"]);
  git("init", "-q");
  git("add", ".");
  git("commit", "-q", "-m", "Start");
  write("src/routes/exports.ts", ["// limited", "// per key", ...lines(84, "exports")]);
  write("src/middleware/rate-limit.ts", lines(46, "limit"));
  write("test/rate-limit.test.ts", lines(30, "test"));
  return folder;
}

/**
 * Runs `fn` with a session in acme/api whose agent started three others, as
 * `pinrail start` does, then deletes them all. The parent's agent sent the
 * first a message once it had finished, and stopped the third, a review,
 * once it had reported; the second still runs its tests. The
 * three are Pinrail's runs of the stand-in, as `withRunningAgent`'s is.
 * `fn` gets the parent's route and the first's session.
 */
async function withDelegation(page, app, fn) {
  await page.clock.setFixedTime(Date.now() + 9 * 60_000);
  const made = [];
  const parent = { agent: "claude-code", session: "5d2e8b17-9c34-4f60-a1b8-e7c03d6f9a42" };
  const route = (agent, id) => `/api/v1/sessions/${agent}/${id}`;
  const origin = (repo, ref) => ({ repo, ref, folder: `/Users/maya/code/${repo.split("/")[1]}` });
  const pause = () => new Promise((r) => setTimeout(r, 600));
  try {
    for (const end = Date.now() + 60_000; (await app.api("GET", "/api/v1/runtime")).state !== "ready";) {
      if (Date.now() > end) throw new Error("the terminal host did not start");
      await new Promise((r) => setTimeout(r, 250));
    }
    fs.mkdirSync(RUN_FOLDER, { recursive: true });

    // the parent: the person's request, and the agent at work on it
    const own = route(parent.agent, parent.session);
    const at = origin("acme/api", "export-limits");
    const status = (text, kind) => app.api("POST", `${own}/status`, { text, origin: at, ...(kind ? { kind } : {}) });
    await app.api("POST", `${own}/reports`, { event: "started", origin: at });
    await app.api("POST", `${own}/reports`, {
      event: "prompt",
      origin: at,
      detail: {
        prompt:
          "The export limits are live. Start an agent for the web app and one for the helpdesk to show the new limit message, and have another agent review the rate limiter before I look at it.",
      },
    });
    await status("Roll out the export limits to the clients", "start");
    const thread = await app.api("GET", own).catch(() => null);
    if (thread?.session) made.push(thread.session);
    await status("Starting the client updates and the review");
    await pause();

    // the three it starts, each with its task, in a repository of its own:
    // Codex and Antigravity, which name their sessions themselves with the
    // ids their stand-ins give, once they have started; the stand-in for
    // Codex gives one id in the api folder and another elsewhere
    const known = async (agent, agentSession) =>
      (await app.api("GET", "/api/v1/sessions?limit=500")).sessions.find(
        (k) => k.agent === agent && k.agent_session === agentSession,
      );
    const start = async ([agent, agentSession], name, stage, repo, ref, task) => {
      const folder = path.join(os.tmpdir(), "pinrail-screenshots", repo.split("/")[1]);
      fs.mkdirSync(folder, { recursive: true });
      const started = await app.api("POST", "/api/v1/runs", {
        host: "local",
        agent,
        folder,
        cols: 100,
        rows: 30,
        task,
        parent,
      });
      made.push(started.session);
      let session = started.session;
      for (const end = Date.now() + 30_000; !session.agent_session;) {
        if (Date.now() > end) throw new Error(`${agent} did not name its session`);
        await new Promise((r) => setTimeout(r, 250));
        session = (await known(agent, agentSession)) ?? session;
      }
      await app.api("PATCH", route(agent, session.id), { name });
      const child = route(agent, session.agent_session);
      const where = origin(repo, ref);
      await app.api("POST", `${child}/reports`, { event: "prompt", origin: where, detail: { prompt: task } });
      await app.api("POST", `${child}/status`, { kind: "start", text: stage, origin: where });
      await pause();
      return { run: started.run, session, child, where };
    };
    const end = "When you are done, end with pinrail status --done and a note that says what you changed.";
    const web = await start(
      ["codex", "0199c2a1-7e3b-7f20-9d41-5b8e3c6a2f17"],
      "Web: show the export limit message",
      "Show the limit message on the export page",
      "acme/web",
      "export-limit-message",
      `When an export answers 429, show "You have reached the export limit. Try again in N seconds." with the seconds from Retry-After. ${end}`,
    );
    const helpdesk = await start(
      ["antigravity", "3f6d9b2e-8a41-4c57-b0e3-91d7c5a2e468"],
      "Helpdesk: show the export limit message",
      "Show the limit message in the export dialog",
      "acme/helpdesk",
      "export-limit-message",
      `Show the export limit message in the helpdesk's export dialog when an export answers 429. ${end}`,
    );
    const review = await start(
      ["codex", "0199c2b4-2d6e-7a31-8c05-6e1f4b9d3a28"],
      "Review the rate limiter",
      "Check how the limiter counts exports",
      "acme/api",
      "export-limits",
      `Review the rate limiter in src/middleware/rate-limit.ts on the branch export-limits. Do not change any files. ${end}`,
    );

    // the web app's agent finishes, and the parent asks for more
    await app.api("POST", `${web.child}/status`, { text: "Showing the message on a 429", origin: web.where });
    await app.api("POST", `${web.child}/reports`, {
      event: "turn_ended",
      end: "done",
      origin: web.where,
      detail: { reply: "The export page shows the limit message with the seconds from Retry-After." },
    });
    await pause();
    const followUp = "Also disable the Export button until the limit resets.";
    await app.api("POST", `${route(web.session.agent, web.session.id)}/messages`, { text: followUp, from: parent });
    await pause();
    await app.api("POST", `${web.child}/reports`, { event: "prompt", origin: web.where, detail: { prompt: followUp } });
    await app.api("POST", `${web.child}/status`, { text: "Disabling the Export button", origin: web.where });
    await app.api("POST", `${web.child}/status`, {
      kind: "done",
      text: "Show the limit message on the export page",
      origin: web.where,
    });
    await app.api("POST", `${web.child}/reports`, {
      event: "turn_ended",
      end: "done",
      origin: web.where,
      detail: { reply: "The Export button stays disabled until the limit resets, with the seconds left on it." },
    });

    // the helpdesk's agent still runs its tests
    await app.api("POST", `${helpdesk.child}/status`, {
      text: "Running the export dialog tests",
      origin: helpdesk.where,
    });

    // the review reports, and the parent stops it
    await app.api("POST", `${review.child}/status`, {
      kind: "note",
      text: "The limiter counts a key's exports per process, so two API servers each allow 100 a minute. Keep the buckets in Redis.",
      origin: review.where,
    });
    await pause();
    await app.api("POST", `/api/v1/runs/${review.run.id}/stop`, { by: parent });
    await pause();
    await status(
      "The web app and the helpdesk show the new message. The review found that each API server counts a key's exports on its own; I moved the buckets to Redis.",
      "note",
    );
    await status("Waiting for the helpdesk tests");
    await fn(own, web.session);
  } finally {
    for (const s of made.reverse()) {
      await app.api("DELETE", route(s.agent, s.id)).catch(() => {});
    }
    await page.clock.setFixedTime(NOW);
  }
}

/** The repository of the inbox scene's own notifications: one that no
 *  fixture uses, so that the inbox filtered to it shows them alone, and
 *  that the scene deletes with everything in it. */
const INBOX_REPO = "acme/billing";

/**
 * Runs `fn` with a notification of every kind in INBOX_REPO, then deletes
 * the repository. Reviews, questions and agents that wait are under Waiting
 * on you; work items an agent added, claimed, commented on, closed and
 * changed, agents that finished, failed and stopped, a note and a withdrawn
 * review are updates. Agents report now, not at the fixed moment of the
 * other scenes, so the page's clock is set a few minutes on meanwhile.
 */
async function withNotifications(page, app, fn) {
  await page.clock.setFixedTime(Date.now() + 6 * 60_000);
  const origin = (ref) => ({ repo: INBOX_REPO, ref, folder: "/Users/maya/code/acme-billing" });
  try {
    // a session: its stage, then what its agent's hooks reported
    const session = async (agent, id, title, ref, reports = []) => {
      const route = `/api/v1/sessions/${agent}/${id}`;
      await app.api("POST", `${route}/reports`, { event: "started", origin: origin(ref) });
      await app.api("POST", `${route}/status`, { kind: "start", text: title, origin: origin(ref) });
      for (const report of [{ event: "prompt", detail: { prompt: title } }, ...reports])
        await app.api("POST", `${route}/reports`, { ...report, origin: origin(ref) });
      return route;
    };

    // the session whose agent works through the invoice export
    const agent = "claude-code";
    const id = "6e1b9d40-37a2-4c85-b0f6-a2d95c7e1834";
    const main = await session(agent, id, "Export invoices as CSV", "invoice-export");
    const as = { by: agent, session: id };
    const add = async (title, body) =>
      (await app.api("POST", "/api/v1/items", { repo: INBOX_REPO, title, ...(body ? { body } : {}), ...as }, "cli"))
        .key;
    const claimed = await add("Export invoices as CSV", "One row for each invoice, with its customer, total and tax.");
    await app.api("PATCH", `/api/v1/items/${claimed}`, { claim: "claim", ...as }, "cli");
    await add("Add a currency column to the export");
    const done = await add("Escape commas in customer names");
    await app.api("POST", `/api/v1/items/${done}/done`, { comment: "Quoted in `src/export/csv.ts`.", ...as }, "cli");
    const cancelled = await add("Support the old XLS format");
    await app.api(
      "PATCH",
      `/api/v1/items/${cancelled}`,
      { status: "cancelled", comment: "Nobody exports XLS any more.", ...as },
      "cli",
    );
    const commented = await add("Paginate the invoice list");
    await app.api(
      "POST",
      `/api/v1/items/${commented}/comments`,
      { body: "The list loads 5,000 invoices at once. A cursor on the invoice date would fix it.", ...as },
      "cli",
    );
    const changed = await add("Show the tax rate on each line");
    await app.api(
      "PATCH",
      `/api/v1/items/${changed}`,
      { title: "Show the tax rate on each invoice line", ...as },
      "cli",
    );

    const submit = (review) =>
      app.api("POST", "/api/v1/reviews", {
        ...review,
        origin: origin("invoice-export"),
        requested_by: agent,
        session: id,
        items: [claimed],
      });
    const list = (title, items) => ({
      plugin: "list",
      title,
      payload: { groups: [{ title, items: items.map((text, i) => ({ id: i + 1, title: text })) }] },
    });
    const withdrawn = await submit(list("Old export endpoints to remove", ["GET /v1/invoices.xls", "GET /v1/export"]));
    await app.api(
      "POST",
      `/api/v1/reviews/${withdrawn.id}/withdraw`,
      { reason: "Both are still called by the mobile app.", by: agent },
      "cli",
    );
    const first = await submit(list("Choose the columns of the export", ["Customer", "Total", "Tax", "Currency"]));
    await submit({ ...list("Choose the columns of the export", ["Customer", "Total", "Tax"]), revises: first.id });
    await submit(list("Check the export against last month's invoices", ["March totals match", "Tax is per line"]));
    await submit({
      kind: "question",
      title: "Should the export include voided invoices?",
      payload: {
        questions: [{ id: "q1", question: "Should the export include voided invoices?", answer: "yes-no" }],
      },
    });
    await app.api("POST", `${main}/status`, { text: "Writing the export", origin: origin("invoice-export") });

    // agents that wait in their terminals
    await session("codex", "019b2c7d-41e8-7a53-9f06-2b4d8e1c3a75", "Fix rounding in the tax totals", "tax-rounding", [
      { event: "needs_input", wait: "permission", detail: { tool: "Bash", summary: "npm test -- tax" } },
    ]);
    await session("opencode", "ses_3d9a1f5c82b74e06", "Migrate the invoices table", "invoice-migration", [
      { event: "needs_input", wait: "question", detail: { summary: "Run the migration on staging first?" } },
    ]);
    // and agents whose turn ended
    await session("claude-code", "b83f6a12-5c9e-4d07-a1e4-7f20c9d6b358", "Send payment reminders", "reminders", [
      {
        event: "turn_ended",
        end: "done",
        detail: { reply: "The reminders go out three days before an invoice is due." },
      },
    ]);
    await session("cursor", "4c7e2d91-8a35-4f6b-b0d2-e19a5c3f7846", "Rename the ledger module", "ledger-rename", [
      { event: "turn_ended", end: "failed", detail: { error: "The connection to the model was lost." } },
    ]);
    await session("copilot", "a05d7b3e-2f94-4c18-96e7-d3b81f4a6c20", "Update the billing dashboard", "dashboard", [
      { event: "turn_ended", end: "done", detail: { reply: "The dashboard shows this month's totals." } },
      { event: "ended" },
    ]);
    const notes = await session("pi", "ses-7b21e9", "Audit the refund flow", "refund-audit");
    await app.api("POST", `${notes}/status`, {
      kind: "note",
      text: "Refunds over 500 skip the approval step. I listed the three code paths in the item.",
      origin: origin("refund-audit"),
    });
    await fn();
  } finally {
    await app.api("DELETE", `/api/v1/repos/${encodeURIComponent(INBOX_REPO)}`).catch(() => {});
    await page.clock.setFixedTime(NOW);
  }
}

/**
 * Runs `fn` with the sessions in REPORTED_SESSIONS and FULL_SESSION, then
 * deletes them. `fn` gets the first, whose agent works, and the full one. A state is the agent's now, not at the
 * fixed moment of the other scenes: an agent that reported work long ago is
 * no longer known to work. So the reports are sent as of now, and the page's
 * clock is set a few minutes on for as long as the sessions show.
 */
async function withReportedSessions(page, app, fn) {
  await page.clock.setFixedTime(Date.now() + 9 * 60_000);
  const made = [];
  // the full session's reviews and work items, which outlive it
  const full = { reviews: [], items: [] };
  const known = async (s) =>
    (await app.api("GET", "/api/v1/sessions?limit=500")).sessions.find(
      (k) => k.agent === s.agent && k.agent_session === s.id,
    );
  try {
    for (const s of REPORTED_SESSIONS) {
      const route = `/api/v1/sessions/${s.agent}/${s.id}`;
      made.push(s);
      await app.api("POST", `${route}/reports`, { ...s.reports[0], origin: s.origin });
      await app.api("POST", `${route}/status`, { kind: "start", text: s.title, origin: s.origin });
      for (const report of s.reports.slice(1))
        await app.api("POST", `${route}/reports`, { ...report, origin: s.origin });
      for (const status of s.statuses ?? []) await app.api("POST", `${route}/status`, { ...status, origin: s.origin });
      if (s.seen) await app.api("PUT", `/api/v1/sessions/${s.agent}/${(await known(s)).id}/seen`);
    }
    made.push(FULL_SESSION);
    Object.assign(full, await fullSession(app));
    await fn(await known(REPORTED_SESSIONS[0]), await known(FULL_SESSION));
  } finally {
    for (const s of made) {
      const session = await known(s);
      if (session) await app.api("DELETE", `/api/v1/sessions/${s.agent}/${session.id}`).catch(() => {});
    }
    for (const review of full.reviews) await app.api("DELETE", `/api/v1/reviews/${review}`).catch(() => {});
    for (const item of full.items) await app.api("DELETE", `/api/v1/items/${item}`).catch(() => {});
    await app.api("PATCH", "/api/v1/settings", {
      sidebar: { sessions: { grouping: "repository", repos: [] } },
    });
    await page.clock.setFixedTime(NOW);
  }
}

/** Types `line` in the terminal of tab `at` of the panel, once it takes the keys. */
async function typeInTerminal(page, panel, at, line) {
  await panel.getByRole("tab").nth(at).click();
  for (const end = Date.now() + 30_000; !/You are typing/.test(await panel.textContent());) {
    if (Date.now() > end) throw new Error("the terminal did not take control");
    await panel.locator(".terminal-surface").click();
    await page.waitForTimeout(400);
  }
  await settle(page, 800);
  await page.keyboard.type(`${line}\n`);
  await settle(page, 500);
}

/** The servers of the hosts card, as the core lists them: one reached over
 *  Tailscale, one on the local network and one over SSH. */
const HOSTS = (() => {
  const probe = (system, arch) => ({
    system,
    arch,
    supported: true,
    user: "maya",
    home: "/home/maya",
    host_version: "0.9.0",
    pinrail_path: "/home/maya/.local/bin/pinrail",
    pinrail_version: "0.9.0",
    linger: true,
  });
  const base = { created_at: "2026-09-14T09:00:00Z", last_seen_at: null };
  const server = (id, name, target, system, [label, arch], connection) => ({
    ...base,
    id,
    name,
    kind: "ssh",
    target,
    system,
    link: {
      enabled: true,
      state: "logged_in",
      install: "current",
      probe: probe(label, arch),
      connection: { enabled: true, state: "ready", ...connection },
    },
  });
  return [
    {
      ...base,
      id: "local",
      name: "This computer",
      kind: "local",
      target: null,
      link: { enabled: true, state: "ready" },
    },
    server("h_build", "build-box", "maya@build-box", "linux", ["Linux", "x86_64"], {
      route: "direct",
      address: "100.64.0.12",
      network: "tailscale",
    }),
    server("h_windows", "windows-pc", "maya@windows-pc", "windows", ["Windows", "x86_64"], {
      route: "direct",
      address: "192.168.1.24",
      network: "lan",
    }),
    server("h_mini", "mac-mini", "maya@mac-mini", "macos", ["Darwin", "arm64"], { route: "ssh" }),
  ];
})();

/** What is left of the agents' limits in the usage card, with one low. */
const USAGE = (() => {
  const at = (hours) => new Date(NOW + hours * 3_600_000).toISOString();
  const limit = (label, used_percent, hours) => ({
    id: label,
    label,
    scope: null,
    window_minutes: null,
    used_percent,
    resets_at: at(hours),
  });
  const agent = (id, name, plan, limits) => ({
    agent: id,
    name,
    status: "ok",
    plan,
    checked_at: at(-0.02),
    limits,
    message: null,
  });
  return {
    checked_at: at(-0.02),
    agents: [
      agent("claude-code", "Claude Code", "Max", [limit("5-hour", 38, 2.2), limit("Weekly", 84, 53)]),
      agent("codex", "Codex", "Plus", [limit("5-hour", 12, 3.7), limit("Weekly", 41, 98)]),
    ],
  };
})();

/** Runs `fn` with the servers of `HOSTS`: three sessions run on the first,
 *  and one on another. The page is answered in place of the core, which has
 *  no servers. */
async function withHosts(page, app, fn) {
  await withReportedSessions(page, app, async () => {
    const { sessions } = await app.api("GET", "/api/v1/sessions?limit=500");
    // the first three on the server, and the idle one on another
    const running = REPORTED_SESSIONS.slice(0, 4).map((r) =>
      sessions.find((s) => s.agent === r.agent && s.agent_session === r.id),
    );
    const runs = running.map((session, i) => ({
      id: `run_${i}`,
      host: i < 3 ? "h_build" : "h_windows",
      host_name: i < 3 ? "build-box" : "windows-pc",
      agent: session.agent,
      state: "running",
      terminal: `${i < 3 ? "h_build" : "h_windows"}:t_${i}`,
      folder: "/home/maya/code/acme-api",
      started_at: new Date(Date.now() - (i + 1) * 11 * 60_000).toISOString(),
      ended_at: null,
      end_reason: null,
      exit_code: null,
      exit_signal: null,
      session: { agent: session.agent, id: session.id, agent_session: session.agent_session },
    }));
    const agents = [
      ["claude-code", "Claude Code"],
      ["codex", "Codex"],
    ].map(([id, name]) => ({
      id,
      name,
      found: true,
      skill: `~/.${id}/skills/pinrail/SKILL.md`,
      state: "connected",
    }));
    const answer = (url, json) => page.route(url, (route) => route.fulfill({ json }));
    await answer(/\/api\/v1\/hosts$/, { hosts: HOSTS });
    await answer(/\/api\/v1\/hosts\/[^/]+\/agents$/, { agents });
    await answer(/\/api\/v1\/hosts\/[^/]+\/devices$/, { devices: [] });
    await answer(/\/api\/v1\/hosts\/[^/]+\/direct$/, {
      addresses: [{ address: "100.64.0.12", network: "tailscale" }],
      direct: { addresses: ["100.64.0.12"], port: 47620 },
    });
    await answer(/\/api\/v1\/runs\?state=live/, { runs });
    await answer(/\/api\/v1\/sessions\?.*running=true/, { sessions: running });
    await fn();
  });
}

/** Opens Settings › Hosts, which shows the page of the first server, or of
 *  `name`, one that needs something. */
async function openHosts(page, app, name = "build-box") {
  await page.goto(`${app.ui}/#/`);
  await inboxRows(page);
  await page.keyboard.press("Meta+,");
  await settingsSection(page, "Hosts").click();
  if (name === "build-box")
    await page.getByRole("list", { name: "Running on build-box" }).getByRole("listitem").nth(2).waitFor();
  else {
    await page
      .getByRole("button", { name: new RegExp(`^${name}`) })
      .first()
      .click();
    await page.getByRole("heading", { name, exact: true }).waitFor();
  }
}

export const scenes = [
  // What's new in 0.4.0
  {
    // the change map of a pull request, with a part selected
    name: "plugin-change-map",
    async run({ page, app, reviews, shot }) {
      await card(page);
      const f = await openReview(page, app, reviews["27-change-map-dedup"]);
      // the app's sidebar hidden, to give the diagram the window's width;
      // the app keeps the choice, so the scene shows it again after
      const hide = page.getByRole("button", { name: "Hide sidebar" });
      if (await hide.count()) await hide.click();
      await f.locator(".cm-part").first().waitFor();
      await settle(page, 400);
      await f.locator('[data-node="ticket-form"]').click();
      await settle(page, 600);
      await shot("plugin-change-map");
      await page.getByRole("button", { name: "Show sidebar" }).click();
    },
  },
  {
    // the change map's details in Settings › Plugins, with its skill turned on
    name: "plugin-skills",
    async run({ page, app, shot }) {
      await card(page);
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.keyboard.press("Meta+,");
      await settingsSection(page, "Plugins").click();
      await page.getByRole("button", { name: "Details of change-map" }).click();
      const skill = page.getByRole("switch", { name: "Skill of change-map" });
      if ((await skill.getAttribute("aria-checked")) !== "true") await skill.click();
      await page.getByTestId("plugin-skill").getByText("In your agents' pinrail skill").waitFor();
      await page.getByTestId("plugin-skill").scrollIntoViewIfNeeded();
      await page.waitForLoadState("networkidle");
      await settle(page, 500);
      await shot("plugin-skills");
    },
  },

  // What's new in 0.5.0
  {
    // questions an agent asked with pinrail ask, waiting in its session's thread
    name: "ask-thread",
    async run({ page, app, reviews, shot }) {
      await card(page);
      await page.goto(`${app.ui}/#/reviews/${reviews["40-ask-commit"]}`);
      await page.getByTestId("question-set").last().waitFor();
      await page.keyboard.press("2");
      await page.getByRole("button", { name: /^Add a note to CI's rustfmt check/ }).click();
      await page.getByRole("textbox", { name: /^Note on CI's rustfmt check/ }).fill("then run the CLI tests");
      await page.keyboard.press("Enter");
      await page.locator("body").click({ position: { x: 5, y: 5 } });
      await settle(page, 500);
      await shot("ask-thread");
    },
  },
  {
    // an agent that started three others: its page with them under it in
    // the sidebar, its list of them, the thread of one, and the sidebar
    // with nesting off
    name: "delegation",
    async run({ page, app, shot }) {
      await withDelegation(page, app, async (own, web) => {
        const parentPath = own.replace("/api/v1", "");
        await page.goto(`${app.ui}/#${parentPath}`);
        await page.getByTestId("thread-delegated").last().waitFor();
        await page.getByTestId("thread-started-sessions").waitFor();
        await settle(page, 600);
        await shot("delegation");

        await page.getByTestId("thread-started-sessions").click();
        await page.getByRole("menu", { name: "Started sessions" }).waitFor();
        await settle(page, 400);
        await shot("delegation-started");
        await page.keyboard.press("Escape");

        // its details hidden, which show the stand-in's folder
        await page.goto(`${app.ui}/#/sessions/${web.agent}/${web.id}`);
        await page.getByTestId("thread").waitFor();
        const details = page.getByRole("complementary", { name: "Session details" });
        if (await details.isVisible()) {
          await page.keyboard.press("Meta+Shift+B");
          await details.waitFor({ state: "hidden" });
        }
        await settle(page, 800);
        await shot("delegation-child");
        await page.keyboard.press("Meta+Shift+B");
        await details.waitFor();

        // nesting off in the sessions menu
        await page.goto(`${app.ui}/#${parentPath}`);
        await page.getByTestId("thread").waitFor();
        const options = page.getByRole("button", { name: "Sessions options" });
        const nest = page.getByRole("menuitemcheckbox", { name: "Nest started sessions" });
        await options.click();
        await nest.click();
        await page.getByTestId("sidebar-session-started").first().waitFor();
        if (await nest.isVisible()) await page.keyboard.press("Escape");
        // the button keeps the focus, and shows its tooltip, until it loses it
        await page.evaluate(() => document.activeElement?.blur());
        await page.mouse.move(1200, 850);
        await settle(page, 400);
        await shot("delegation-flat");
        // the app keeps the choice, which the scenes after this one do not want
        await options.click();
        await nest.click();
        if (await nest.isVisible()) await page.keyboard.press("Escape");
        await settle(page, 300);
      });
    },
  },
  {
    // the agents' sessions, those waiting for the person first
    name: "sessions",
    async run({ page, app, shot }) {
      await card(page);
      await page.goto(`${app.ui}/#/sessions`);
      await page.getByTestId("session-row").first().waitFor();
      await settle(page, 400);
      await shot("sessions");
    },
  },
  {
    // the periodic table of the sessions' elements, one card kept open
    name: "periodic-table",
    async run({ page, app, shot }) {
      // a few months of sessions, so the table is well filled; they are
      // deleted afterwards, by the ids Pinrail gave them
      const list = async () =>
        (await app.api("GET", "/api/v1/sessions?limit=1000&include_archived=true")).sessions.map(
          (s) => `${s.agent}/${s.id}`,
        );
      const before = new Set(await list());
      const agents = ["claude-code", "codex", "opencode", "pi", "agy"];
      for (let i = 0; i < 90; i++)
        await app.api("POST", `/api/v1/sessions/${agents[i % agents.length]}/periodic-${i}/status`, {
          text: "Finished",
          kind: "done",
          origin: { repo: "northwind/orders" },
        });
      const extra = (await list()).filter((s) => !before.has(s));
      try {
        await page.goto(`${app.ui}/#/elements`);
        const found = page.locator('[data-testid="ptable-cell"].is-found');
        await found.first().waitFor();
        await found.nth(Math.floor((await found.count()) / 2)).click();
        await settle(page, 600);
        await shot("periodic-table");
      } finally {
        for (const s of extra) await app.api("DELETE", `/api/v1/sessions/${s}`);
      }
    },
  },
  {
    // a session's thread with the statuses its agent reported, between its
    // question, its note and its work items, up to the agent saying it has
    // finished
    name: "session-status",
    async run({ page, app, shot }) {
      await card(page);
      await page.goto(`${app.ui}/#/sessions/claude-code/3c8d1f60-2b7a-4e19-8f05-9d4c6a1e7b23`);
      await page.getByTestId("finished").last().waitFor();
      // from the start of the stage; the header says it has finished
      await page.locator(".thread-items").evaluate((el) => (el.scrollTop = 0));
      await settle(page, 400);
      await shot("session-status");
    },
  },
  {
    // a note an agent sent with pinrail status --note, with a chart it made
    name: "status-note",
    async run({ page, app, shot }) {
      await card(page);
      await page.goto(`${app.ui}/#/sessions/claude-code/3c8d1f60-2b7a-4e19-8f05-9d4c6a1e7b23`);
      const note = page.getByTestId("note").first();
      const chart = note.getByRole("img", { name: "p95 latency under load" });
      await chart.waitFor();
      // the whole note, with its chart in view
      await note.getByRole("button", { name: "Show more" }).click();
      await note.evaluate((el) => el.scrollIntoView({ block: "start" }));
      await settle(page, 500);
      await shot("status-note");
    },
  },
  {
    // a theme chosen for dark and for light, in Settings › Appearance
    name: "themes-card",
    async run({ page, app, shot }) {
      await card(page);
      await app.api("PATCH", "/api/v1/settings", {
        appearance: { dark_theme: "nord", light_theme: "solarized-light" },
      });
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.keyboard.press("Meta+,");
      await settingsSection(page, "Appearance").click();
      await settle(page, 500);
      await shot("themes-card");
      await app.api("PATCH", "/api/v1/settings", {
        appearance: { dark_theme: "dark", light_theme: "light" },
      });
    },
  },
  // What's new in 0.6.0
  {
    // the Work items page, a plan nested under its item, with the step in
    // progress open in the panel
    name: "work-items-card",
    async run({ page, app, shot }) {
      await card(page);
      const key = (await app.api("GET", "/api/v1/items?repo=acme/api")).items.find((i) =>
        i.title.startsWith("Answer 429"),
      ).key;
      await page.goto(`${app.ui}/#/items?open=${key}`);
      await page.getByTestId("item-panel").waitFor();
      await page.mouse.move(5, 570);
      await settle(page, 500);
      await shot("work-items-card");
    },
  },
  {
    // the workspace switcher open on its menu, for the docs
    name: "workspaces",
    async run({ page, app, shot }) {
      await withWorkspaces(app, async () => {
        await openSwitcher(page, app);
        const menu = await page.getByRole("menu").boundingBox();
        await shot("workspaces", page, {
          clip: {
            x: 0,
            y: 0,
            width: Math.ceil(menu.x + menu.width + 24),
            height: Math.ceil(menu.y + menu.height + 24),
          },
        });
      });
    },
  },
  {
    // Settings › Projects at the Work workspace, with the menu of its tab
    name: "workspaces-manage",
    async run({ page, app, shot }) {
      await page.setViewportSize({ width: 1180, height: 620 });
      await withWorkspaces(app, async () => {
        await page.goto(`${app.ui}/#/projects`);
        await page.getByTestId("project-group").first().waitFor();
        await page.getByRole("tab", { name: /^Work/ }).click();
        await page.getByRole("button", { name: "Work workspace actions" }).click();
        await page.getByRole("menuitem", { name: "Delete workspace…" }).waitFor();
        await page.mouse.move(5, 610);
        await settle(page, 500);
        await shot("workspaces-manage");
      });
    },
  },
  {
    // the search in Settings, with its matches grouped by page
    name: "settings-search",
    async run({ page, app, shot }) {
      await page.setViewportSize({ width: 1180, height: 560 });
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.keyboard.press("Meta+,");
      await settingsSection(page, "Appearance").waitFor();
      await page.keyboard.press("/");
      await page.keyboard.type("terminal");
      await settle(page, 400);
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Enter");
      await page.mouse.move(5, 550);
      await settle(page, 900);
      await shot("settings-search");
    },
  },
  {
    // the switcher open over the inbox of the Work workspace
    name: "workspaces-card",
    async run({ page, app, shot }) {
      await card(page);
      await withWorkspaces(app, async () => {
        await openSwitcher(page, app);
        await shot("workspaces-card");
      });
    },
  },
  {
    // What's new in 0.9.0: Settings › Hosts, at a server with agents at work
    name: "hosts-card",
    async run({ page, app, shot }) {
      await card(page);
      await withHosts(page, app, async () => {
        await openHosts(page, app);
        await page.mouse.move(5, 570);
        await settle(page, 500);
        await shot("hosts-card");
      });
    },
  },
  {
    // the Remote hosts page of the docs: a host's page, the dialog that adds
    // one, and the choice of a server for a new session
    name: "hosts-docs",
    async run({ page, app, shot }) {
      await page.setViewportSize({ width: 1180, height: 610 });
      await withHosts(page, app, async () => {
        const config = [
          ["staging", "staging.example.com", "deploy"],
          ["gpu-box", "10.0.4.20", "maya"],
          ["mac-mini", "mac-mini.local", "maya"],
        ].map(([alias, hostname, user]) => ({ alias, hostname, user, port: null, added: alias === "mac-mini" }));
        await page.route(/\/api\/v1\/hosts\/ssh-config$/, (route) => route.fulfill({ json: { hosts: config } }));
        await page.route(/\/api\/v1\/folders\/recent/, (route) =>
          route.fulfill({
            json: {
              folders: [
                { folder: "/home/maya/code/acme-api", repo: "acme/api", branch: "main", exists: true, used_at: NOW },
              ],
            },
          }),
        );
        await openHosts(page, app);
        await page.mouse.move(5, 600);
        await settle(page, 500);
        await shot("hosts");

        await page.getByRole("button", { name: "Add a remote host" }).click();
        const dialog = page.getByRole("dialog", { name: "Add a remote host" });
        await dialog.getByRole("option", { name: /staging/ }).waitFor();
        await page.mouse.move(5, 600);
        await settle(page, 500);
        await shot("hosts-add", dialog);
        await dialog.getByRole("radio", { name: /Pair with a code/ }).click();
        await dialog.getByLabel("Pairing link").waitFor();
        await page.mouse.move(5, 600);
        await settle(page, 500);
        await shot("hosts-pair", dialog);
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await dialog.waitFor({ state: "hidden" });

        // the choice of an address for the direct connection
        await page.getByRole("button", { name: "Change the route" }).click();
        const route = page.locator(".host-route");
        await route.waitFor();
        await page.mouse.move(5, 600);
        await settle(page, 500);
        const connection = page.getByTestId("host-page-h_build");
        const [column, panel] = [await connection.boundingBox(), await route.boundingBox()];
        await shot("hosts-route", page, {
          clip: {
            x: Math.round(column.x) - 12,
            y: Math.round(panel.y) - 90,
            width: Math.round(column.width) + 24,
            height: Math.round(panel.height) + 100,
          },
        });

        // a server that was just added, before Pinrail is installed there
        const staging = structuredClone(HOSTS[1]);
        Object.assign(staging, { id: "h_staging", name: "staging", target: "deploy@staging.example.com" });
        staging.link = { enabled: true, state: "logged_in", install: "needed", probe: staging.link.probe };
        Object.assign(staging.link.probe, {
          host_version: null,
          agents: [
            { id: "claude-code", label: "Claude Code" },
            { id: "codex", label: "Codex" },
          ],
        });
        await page.route(/\/api\/v1\/hosts$/, (r) => r.fulfill({ json: { hosts: [...HOSTS, staging] } }));
        await page.reload();
        await openHosts(page, app, "staging");
        await page.mouse.move(5, 600);
        await settle(page, 500);
        await shot("hosts-setup", page, { clip: { x: 220, y: 40, width: 960, height: 390 } });
        await page.route(/\/api\/v1\/hosts$/, (r) => r.fulfill({ json: { hosts: HOSTS } }));

        // the header of a session on a server, and its row in the sidebar
        const [{ agent, id: agentSession }] = REPORTED_SESSIONS;
        const { sessions } = await app.api("GET", "/api/v1/sessions?limit=500");
        const { id } = sessions.find((k) => k.agent === agent && k.agent_session === agentSession);
        const onServer = (value) => {
          if (!value || typeof value !== "object") return;
          if (value.id === id && value.agent === agent) value.host = "h_build";
          Object.values(value).forEach(onServer);
        };
        await page.route(/\/api\/v1\/sessions/, async (r) => {
          if (r.request().method() !== "GET") return r.fallback();
          const response = await r.fetch();
          if (!/json/.test(response.headers()["content-type"] ?? "")) return r.fulfill({ response });
          const json = await response.json();
          onServer(json);
          await r.fulfill({ response, json });
        });
        await page.goto(`${app.ui}/#/sessions/${agent}/${id}`);
        await page.reload();
        await page.getByTestId("session-host").getByText("build-box").waitFor();
        await page.mouse.move(5, 600);
        await settle(page, 600);
        // wide enough for the whole name, cut after the badge's menu button
        await page.setViewportSize({ width: 1500, height: 610 });
        await settle(page, 400);
        const badge = await page.getByTestId("session-host").boundingBox();
        await shot("session-host", page, {
          clip: { x: 220, y: 39, width: Math.round(badge.x + badge.width) + 50 - 220, height: 62 },
        });
        await page.setViewportSize({ width: 1180, height: 610 });

        await page.goto(`${app.ui}/#/sessions/new`);
        await page.reload();
        await page.getByRole("button", { name: /^Host: / }).click();
        await page.getByRole("menuitem", { name: /build-box/ }).click();
        await page.getByRole("button", { name: /^Folder: .*acme-api/ }).waitFor();
        await page
          .getByRole("textbox", { name: "First message" })
          .fill("Fix the login redirect after a session expires.");
        await page.getByRole("button", { name: "Host: build-box" }).click();
        await page.mouse.move(5, 600);
        await settle(page, 500);
        const main = await page.locator(".app-main").boundingBox();
        await shot("new-session-host", page, {
          clip: { x: Math.round(main.x), y: 130, width: Math.round(main.width), height: 276 },
        });
      });
    },
  },
  {
    // What's new in 0.9.0: the person's own terminals, under a session
    name: "terminals-card",
    async run({ page, app, shot }) {
      const folder = terminalFolder();
      const opened = [];
      await card(page);
      try {
        await withRunningAgent(page, app, async (session) => {
          for (let i = 0; i < 2; i++)
            opened.push(await app.api("POST", "/api/v1/shells", { folder, repo: "acme/api", cols: 120, rows: 14 }));
          await page.goto(`${app.ui}/#/sessions/${session.agent}/${session.id}`);
          await page.getByRole("tablist", { name: "Session view" }).getByRole("tab", { name: "Summary" }).click();
          const details = page.getByRole("complementary", { name: "Session details" });
          await settle(page, 800);
          const hid = await details.isVisible();
          if (hid) {
            await page.keyboard.press("Meta+Shift+B");
            await details.waitFor({ state: "hidden" });
          }
          const panel = page.getByRole("region", { name: "Terminals" });
          if (!(await panel.isVisible())) await page.keyboard.press("Meta+J");
          // lower than usual, so that the session's last note shows above it
          const edge = await panel.boundingBox();
          await page.mouse.move(700, edge.y);
          await page.mouse.down();
          await page.mouse.move(700, edge.y + 90, { steps: 6 });
          await page.mouse.up();
          await typeInTerminal(page, panel, 0, "tail -f log/development.log");
          await panel.getByRole("tab").nth(0).getByText("tail -f").waitFor();
          await typeInTerminal(page, panel, 1, "git status --short");
          await page.mouse.move(5, 570);
          await settle(page, 1200);
          await shot("terminals-card");
          if (hid) {
            await page.locator(".app-main").focus();
            await page.keyboard.press("Meta+Shift+B");
            await details.waitFor();
          }
        });
      } finally {
        for (const { terminal } of opened) await app.api("DELETE", `/api/v1/shells/${terminal}`).catch(() => {});
      }
    },
  },
  {
    // the agents' limits, above the button that opens them
    name: "agent-usage",
    async run({ page, app, shot }) {
      await page.setViewportSize({ width: 1180, height: 700 });
      await page.route(/\/api\/v1\/agents\/usage/, (route) => route.fulfill({ json: USAGE }));
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.getByRole("button", { name: "Agent usage" }).click();
      const popover = page.getByRole("dialog", { name: "Agent usage" });
      await popover.getByRole("region", { name: "Codex" }).waitFor();
      await page.mouse.move(700, 5);
      await settle(page, 500);
      const box = await popover.boundingBox();
      const y = Math.round(box.y - 60);
      await shot("agent-usage", page, { clip: { x: 0, y, width: 560, height: 700 - y } });
    },
  },
  {
    // What's new in 0.9.0: what is left of the agents' limits
    name: "usage-card",
    async run({ page, app, shot }) {
      await card(page);
      await page.route(/\/api\/v1\/agents\/usage/, (route) => route.fulfill({ json: USAGE }));
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.getByRole("button", { name: "Agent usage" }).click();
      await page.getByRole("dialog", { name: "Agent usage" }).getByRole("region", { name: "Codex" }).waitFor();
      await page.mouse.move(5, 570);
      await settle(page, 500);
      await shot("usage-card");
    },
  },
  {
    // the Projects page, with two projects of several repositories
    name: "projects-card",
    async run({ page, app, shot }) {
      await card(page);
      await withProjects(app, async () => {
        await page.goto(`${app.ui}/#/projects`);
        await page.getByTestId("project-group").first().waitFor();
        await page.mouse.move(5, 570);
        await settle(page, 500);
        await shot("projects-card");
      });
    },
  },
  {
    // the inbox grouped by project
    name: "inbox-projects-card",
    async run({ page, app, shot }) {
      await card(page);
      await withProjects(app, async () => {
        await app.api("PATCH", "/api/v1/settings", { inbox: { layout: "project" } });
        try {
          await page.goto(`${app.ui}/#/`);
          await inboxRows(page);
          await page.mouse.move(5, 570);
          await settle(page, 500);
          await shot("inbox-projects-card");
        } finally {
          await app.api("PATCH", "/api/v1/settings", { inbox: { layout: "repository" } });
        }
      });
    },
  },
  {
    // the Sessions page, now that sessions are out of Labs
    name: "sessions-card",
    async run({ page, app, shot }) {
      await card(page);
      await page.goto(`${app.ui}/#/sessions`);
      await page.getByTestId("session-row").first().waitFor();
      await page.mouse.move(5, 570);
      await settle(page, 400);
      await shot("sessions-card");
    },
  },
  {
    // What's new in 0.7.0: an agent Pinrail runs, in the Split view
    name: "run-agents-card",
    async run({ page, app, shot }) {
      await card(page);
      await withRunningAgent(page, app, async (session) => {
        await page.goto(`${app.ui}/#/sessions/${session.agent}/${session.id}`);
        const views = page.getByRole("tablist", { name: "Session view" });
        await views.waitFor();
        await settle(page, 800);
        const details = page.getByRole("complementary", { name: "Session details" });
        if (await details.isVisible()) {
          await page.keyboard.press("Meta+Shift+B");
          await details.waitFor({ state: "hidden" });
        }
        await views.getByRole("tab", { name: "Split view" }).click();
        await page.getByTestId("terminal-bar").waitFor();
        // the terminal takes the window's size once it is clicked, and a
        // click before its stream is live is dropped
        const typing = () =>
          page.evaluate(() =>
            /You are typing/.test(document.querySelector('[data-testid="terminal-bar"]')?.textContent ?? ""),
          );
        for (const end = Date.now() + 30_000; !(await typing());) {
          if (Date.now() > end) throw new Error("the terminal did not take control");
          await page.locator(".terminal-surface").click();
          await page.waitForTimeout(400);
        }
        await page.mouse.move(5, 570);
        await settle(page, 1200);
        await shot("run-agents-card");
        // the app remembers the hidden details, which the scenes after
        // this one show: the summary takes the keys from the terminal
        await views.getByRole("tab", { name: "Summary" }).click();
        await page.keyboard.press("Meta+Shift+B");
        await details.waitFor();
      });
    },
  },
  {
    // What's new in 0.7.0: the sidebar's sessions under their states,
    // beside a session whose agent works
    name: "session-states-card",
    async run({ page, app, shot }) {
      await card(page);
      const sessions = (await app.api("GET", "/api/v1/settings")).sidebar.sessions;
      try {
        await withReportedSessions(page, app, async (session) => {
          await app.api("PATCH", "/api/v1/settings", {
            sidebar: { sessions: { grouping: "status", repos: ["acme/api"] } },
          });
          await page.goto(`${app.ui}/#/sessions/${session.agent}/${session.id}`);
          await page.getByTestId("presence-chip").waitFor();
          await page.mouse.move(5, 570);
          await settle(page, 800);
          await shot("session-states-card");
        });
      } finally {
        await app.api("PATCH", "/api/v1/settings", {
          sidebar: { sessions: { grouping: sessions.grouping, repos: sessions.repos } },
        });
      }
    },
  },
  {
    // What's new in 0.7.0: the inbox, with a work item open beside it
    name: "inbox-card",
    async run({ page, app, shot }) {
      await card(page);
      const key = (await app.api("GET", "/api/v1/items?repo=acme/api")).items.find((i) =>
        i.title.startsWith("Answer 429"),
      ).key;
      await page.goto(`${app.ui}/#/?open=item:${key}`);
      await page.getByTestId("item-panel").waitFor();
      await page.mouse.move(5, 570);
      await settle(page, 600);
      await shot("inbox-card");
    },
  },
  {
    // What's new in 0.7.0: a message to an agent, with a screenshot
    // attached, as the agent took it
    name: "message-card",
    async run({ page, app, shot }) {
      await card(page);
      await withReportedSessions(page, app, async (session) => {
        // the file as the message box saves it, in the session's files
        const files = path.join(app.data, "sessions", session.agent, session.id, "files");
        fs.mkdirSync(files, { recursive: true });
        const image = path.join(files, "export-rates.png");
        fs.copyFileSync(path.join(app.root, "e2e", "screenshots", "fixtures", "assets", "export-rates.png"), image);
        await app.api("POST", `/api/v1/sessions/${session.agent}/${session.id}/messages`, {
          text: `The bulk export still goes over the limit, as this morning's chart shows.\n\n${image}`,
        });
        // the agent takes it with its next status, and the thread shows it
        // with its picture
        const route = `/api/v1/sessions/${session.agent}/${session.agent_session}`;
        const { messages } = await app.api("POST", `${route}/status`, {
          text: "Checking the bulk export against the limit",
        });
        // the CLI says it printed them, which delivers them
        await app.api("POST", `${route}/messages/ack`, { ids: messages.map((m) => m.id) });
        await page.goto(`${app.ui}/#/sessions/${session.agent}/${session.id}`);
        // the message among the turns, delivered, not waiting above the box
        const delivered = page.getByTestId("thread").getByText(/^Delivered/);
        await delivered.waitFor();
        await delivered.scrollIntoViewIfNeeded();
        await page.mouse.move(5, 570);
        await settle(page, 800);
        await shot("message-card");
      });
    },
  },
  {
    // What's new in 0.8.0: another session named in a message with @
    name: "mention-card",
    async run({ page, app, shot }) {
      await card(page);
      await withReportedSessions(page, app, async (session) => {
        await page.goto(`${app.ui}/#/sessions/${session.agent}/${session.id}`);
        const box = page.getByRole("textbox", { name: "Message to the agent" });
        await box.click();
        await page.keyboard.type("Check how @");
        await page.locator(".session-picker-state").first().waitFor();
        await page.mouse.move(5, 570);
        await settle(page, 800);
        await shot("mention-card");
      });
    },
  },
  {
    // What's new in 0.8.0: sessions pinned at the top of the sidebar
    name: "pinned-card",
    async run({ page, app, shot }) {
      await card(page);
      await withReportedSessions(page, app, async (session, full) => {
        for (const s of [full, session]) await app.api("PUT", `/api/v1/sessions/${s.agent}/${s.id}/pin`);
        await page.goto(`${app.ui}/#/sessions/${full.agent}/${full.id}`);
        await page.getByText("Pinned", { exact: true }).first().waitFor();
        await page.mouse.move(5, 570);
        await settle(page, 800);
        await shot("pinned-card");
      });
    },
  },
  {
    name: "inbox",
    async run({ page, app, shot }) {
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await settle(page);
      await shot("inbox", page, { site: true });
    },
  },
  {
    name: "history",
    async run({ page, app, shot }) {
      await page.goto(`${app.ui}/#/?tab=history`);
      await page.waitForLoadState("networkidle");
      await settle(page, 500);
      await shot("history");
    },
  },
  {
    // a finding in focus: two verdicts given, and a note on this one being written
    name: "review",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["10-review-webhooks"]);
      await f.locator("#card-3 button", { hasText: "Accept" }).click();
      await f.locator("#card-4 button", { hasText: "Reject" }).click();
      await note(f, 4, "Fine as it is; the log already has the delivery id.");
      await f.locator('[data-act="save-note"][data-id="4"]').click();
      await f.locator("#card-1 button", { hasText: "Accept" }).click();
      if (!(await f.locator('[data-note-ta="1"]').count()))
        await f.locator('[data-act="open-note"][data-id="1"]').click();
      await f
        .locator('[data-note-ta="1"]')
        .fill("Agreed. Re-enqueue with runAt = now + backoff(attempt), and keep MAX_ATTEMPTS on the job");
      await f.locator("#card-1").scrollIntoViewIfNeeded();
      await f.locator("#card-1").evaluate((el) => el.scrollIntoView({ block: "center" }));
      await settle(page);
      await shot("review");
      await shot("review-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // round two, with the first round's verdicts beside it
    name: "rounds",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["21-review-ratelimit-r2"]);
      await f.locator("#card-4 button", { hasText: "Accept" }).click();
      await settle(page);
      await shot("rounds");
    },
  },
  {
    // the favourite on the stage, a change pinned to its base and another being written on its shade
    name: "model",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["19-model-halden"]);
      await f.locator(".pick .still img").first().waitFor();
      const verdict = async (index, action, note) => {
        await f.locator(".pick").nth(index).click();
        await f.locator(`.choice[data-action="${action}"]`).click();
        // the note field opens with its button
        if (note) {
          await f.locator(".add-note").click();
          await f.locator("#note").fill(note);
        }
        await settle(page, 150);
      };
      await verdict(1, "drop", "A lamp that cannot be aimed is not a desk lamp");
      await verdict(2, "keep");
      await verdict(0, "favorite", "Warmer overall; it reads a little cold next to Column");
      await f.locator("[data-part]").filter({ hasText: "Base" }).click();
      await f.locator("#part-note").fill("A darker oak, closer to the walnut of Column");
      await f.locator("#part-note").press("Enter");
      await f.locator("[data-part]").filter({ hasText: "Shade" }).click();
      await f.locator("#part-note").fill("Wider and shallower, so the bulb is hidden from the chair");
      // back to the top: the model's name and reasoning above the stage
      await f.locator("#sheet").evaluate((el) => {
        el.scrollTop = 0;
      });
      await settle(page, 600);
      await shot("model-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // the favourite boxed and pinned where it should change, another kept,
    // one dropped, and a note on the favourite as a whole
    name: "image",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["22-image-tern"]);
      await f.locator(".stage .art").waitFor();
      const verdict = async (index, action) => {
        await f.locator(".pick").nth(index).click();
        await f.locator(`.choice[data-action="${action}"]`).click();
        await settle(page, 150);
      };
      await verdict(1, "keep");
      await verdict(2, "drop");
      await verdict(0, "favorite");
      // a box over the cut-off cloud, and a pin on the plane's nose
      const art = await f.locator(".stage .art").boundingBox();
      const at = (x, y) => [art.x + art.width * x, art.y + art.height * y];
      await page.mouse.move(...at(0.9, 0.4));
      await page.mouse.down();
      await page.mouse.move(...at(0.99, 0.55), { steps: 6 });
      await page.mouse.up();
      await f.locator("#region-note").fill("Remove this cloud: it is cut off by the edge");
      await f.locator("#region-note").press("Enter");
      await page.mouse.click(...at(0.86, 0.3));
      await f.locator("#region-note").fill("Tilt the nose up a little, towards the sun");
      await f.locator("#region-note").press("Enter");
      await f.getByRole("button", { name: "Add a note" }).click();
      await f.locator("#note").fill("The direction. Keep the palette **exactly** as it is.");
      await f.locator("#note").press("Escape");
      await f.locator("#sheet").evaluate((el) => {
        el.scrollTop = 0;
      });
      await settle(page, 600);
      await shot("image");
      await shot("image-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // a word and a stretch commented, a cut, the take favourited
    name: "audio",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["24-audio-fieldnotes"]);
      await f.locator(".mini canvas").nth(3).waitFor();
      await f.locator(".pick").nth(1).click();
      await f
        .locator("[data-w]")
        .filter({ hasText: /^Nguyen$/ })
        .click();
      await f.locator("body").press("c");
      await f.locator("#mark-note").fill('Mispronounced: it is "Win", one syllable');
      await f.locator("#mark-note").press("Enter");
      const words = f.locator("[data-w]");
      await words.nth(9).hover();
      await page.mouse.down();
      await words.nth(15).hover();
      await page.mouse.up();
      await f.locator("body").press("c");
      await f.locator("#mark-note").fill("Too fast here; give the bridge a beat");
      await f.locator("#mark-note").press("Enter");
      await words.nth(5).hover();
      await page.mouse.down();
      await words.nth(6).hover();
      await page.mouse.up();
      await f.locator("body").press("Backspace");
      await f.locator("body").press("f");
      await words.nth(12).click();
      await settle(page, 600);
      await shot("audio-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // the first two requests fixed, the third not, with a note
    name: "visual-diff",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["25-visual-diff-acme"]);
      await f.locator(".pick .thumb img").nth(1).waitFor();
      // the frame takes the keys from here
      await f.locator("#pair-name").click();
      // f marks a request fixed, x not fixed, and Shift+N goes to the next one
      await page.keyboard.press("f");
      await page.keyboard.press("Shift+N");
      await page.keyboard.press("f");
      await page.keyboard.press("Shift+N");
      await page.keyboard.press("x");
      await f.locator('[data-note-for="2"]').fill("Still misspelled, now as “projcts”.");
      // back to the top, where the two images are compared
      await f.locator("html").evaluate(() => {
        for (const el of document.querySelectorAll("*")) if (el.scrollTop) el.scrollTop = 0;
      });
      await settle(page, 600);
      await shot("visual-diff-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // five seconds in: an area of the frame commented, and a comment at the moment
    name: "video",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["26-video-promo"]);
      await f.locator("#timeline[data-duration]").waitFor();
      // a click on the header gives the view the keyboard
      await f.locator(".top").click({ position: { x: 2, y: 2 } });
      for (let i = 0; i < 5; i++) await page.keyboard.press("Shift+ArrowRight");
      const b = await f.locator("#overlay").boundingBox();
      await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.48);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width * 0.88, b.y + b.height * 0.96, { steps: 6 });
      await page.mouse.up();
      await f.locator("#mark-note").fill("Smaller: the mark crowds the line it stops");
      await f.locator("#mark-note").press("Enter");
      await page.keyboard.press("c");
      await f.locator("#mark-note").fill("Hold this a beat longer before the cut");
      await f.locator("#mark-note").press("Enter");
      await settle(page, 600);
      await shot("video-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // a change asked for on a section and a question on the diagram
    name: "markdown",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["23-markdown-retries"]);
      await f.locator(".diagram svg").waitFor({ timeout: 15_000 });
      const comment = async (open, kind, text) => {
        await open();
        if (kind === "question") await f.getByRole("radio", { name: "Question" }).click();
        await f.locator("#compose-body").fill(text);
        await f.locator("#compose-body").press("Enter");
        await settle(page, 150);
      };
      await comment(
        async () => {
          await f.locator(".rendered h3").hover();
          await f.locator(".rendered h3 [data-comment-section]").click();
        },
        "change",
        "Show the delays up to the eighth try, so the hour adds up.",
      );
      await comment(
        async () => {
          // the button shows on hover, which the app's frame does not
          // always register here: hover for the look, then press it
          await f.locator(".diagram").scrollIntoViewIfNeeded();
          await f.locator(".diagram").hover();
          await f.locator("[data-comment-diagram]").evaluate((button) => button.click());
        },
        "question",
        "Where does Retry-After come in?",
      );
      // the Design section at the top: its diagram, with the question on it
      await f.locator(".rendered h2", { hasText: "Design" }).evaluate((el) => el.scrollIntoView({ block: "start" }));
      await settle(page, 600);
      await shot("markdown");
      await shot("markdown-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // a part selected, its file in the drawer with a comment on three of its
    // lines, and a comment on the part being typed
    name: "change-map",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["27-change-map-dedup"]);
      await f.locator(".cm-part").first().waitFor();
      await f.locator('[data-node="ticket-form"]').click();
      await f.locator(".cm-file", { hasText: "TicketForm.tsx" }).click();
      // drag down the gutter from line 47 to 49
      await f.locator('[data-line="new:47"]').hover();
      const from = await f.getByRole("button", { name: "Comment on line 47" }).boundingBox();
      const to = await f.locator('[data-line="new:49"]').boundingBox();
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 5 });
      await page.mouse.up();
      await f.locator("#line-comment").fill("Keep the key after a failed save, so that a retry sends it again.");
      await f.locator("#line-comment").press("Enter");
      await f.getByPlaceholder("Add a comment").fill("Disable the whole form while it saves, not only the button");
      await settle(page, 600);
      await shot("change-map");
      await shot("change-map-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // a sequence diagram: the second save, its conflict reply selected
    name: "change-map-sequence",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["27-change-map-dedup"]);
      await closeDiff(f);
      await f.locator('[data-tab="second-save"]').click();
      await f.locator('[data-item="n7"]').click();
      await settle(page, 600);
      await shot("change-map-sequence");
    },
  },
  {
    // a state diagram: the Save button, the transition from a failed save selected
    name: "change-map-state",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["27-change-map-dedup"]);
      await closeDiff(f);
      await f.locator('[data-tab="save-button"]').click();
      await f.locator('[data-item="t4"]').click();
      await settle(page, 600);
      await shot("change-map-state");
    },
  },
  {
    // the ticket form's screenshots side by side, a comment on the Save button
    name: "change-map-screens",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["27-change-map-dedup"]);
      await f.locator('[data-node="ticket-form"]').click();
      await f.getByRole("button", { name: /Show Save while saving larger/ }).click();
      const viewer = f.getByTestId("screen-viewer");
      await viewer.getByRole("radio", { name: "Side by side" }).click();
      await settle(page, 400);
      const after = await viewer.locator("figure", { hasText: "After" }).locator("img").boundingBox();
      const at = (x, y) => [after.x + after.width * x, after.y + after.height * y];
      await page.mouse.move(...at(0.74, 0.8));
      await page.mouse.down();
      await page.mouse.move(...at(0.93, 0.95), { steps: 6 });
      await page.mouse.up();
      await f.locator("#area-comment").fill("The spinner hides the button's label: keep the word Saving");
      await f.locator("#area-comment").press("Enter");
      await settle(page, 600);
      await shot("change-map-screens");
    },
  },
  {
    // two comments pinned, a third element picked and its comment being typed
    name: "artifact",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["12-artifact-landing"]);
      const comment = async (selector, text, save = true) => {
        if (!(await f.locator("[data-select]").getAttribute("class"))?.includes("is-on"))
          await f.locator("[data-select]").click();
        await f.locator(`[data-artifact] ${selector}`).first().click();
        await f.locator("[data-comment-text]").fill(text);
        if (save) await f.locator("[data-save]").click();
        await settle(page, 200);
      };
      await comment(
        "#hero h1",
        "Lead with the outcome: “Show the right shipping price at checkout.” Keep the carrier count as the subline.",
      );
      await comment(
        "#pricing .price",
        "Add a second column for volume pricing past 1M requests; enterprise buyers ask first.",
      );
      await comment("#features .card h3", "Rename to “One schema for every carrier”", false);
      // clicks scroll the page wherever timing leaves it; set it: the cards
      // at the top, the comment being written and the second pin below
      await f.locator("[data-artifact] #features").evaluate((el) => {
        el.scrollIntoView({ block: "start", behavior: "instant" });
        let scroller = (el.getRootNode().host ?? el).parentElement;
        while (scroller && scroller.scrollHeight <= scroller.clientHeight) scroller = scroller.parentElement;
        scroller?.scrollBy({ top: -24, behavior: "instant" });
      });
      await settle(page);
      await shot("artifact-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // the view as the review opens, for the plugin gallery
    name: "logo-view",
    async run({ page, app, reviews, shot }) {
      await openReview(page, app, reviews["17-logo-tidemark"]);
      await settle(page, 1500);
      await shot("logo-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // the view as the review opens, for the plugin gallery
    name: "calendar-view",
    async run({ page, app, reviews, shot }) {
      await openReview(page, app, reviews["18-calendar-week"]);
      await settle(page, 1500);
      await shot("calendar-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // the view as the review opens, for the plugin gallery
    name: "palette-view",
    async run({ page, app, reviews, shot }) {
      await openReview(page, app, reviews["12c-palette-fernway"]);
      await settle(page, 1500);
      await shot("palette-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // the view as the review opens, for the plugin gallery
    name: "motion-view",
    async run({ page, app, reviews, shot }) {
      await openReview(page, app, reviews["12d-motion-save"]);
      await settle(page, 1500);
      await shot("motion-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // the view as the review opens, for the plugin gallery
    name: "trade-view",
    async run({ page, app, reviews, shot }) {
      await openReview(page, app, reviews["12e-trade-gold"]);
      await settle(page, 1500);
      await shot("trade-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // a schema change with a comment saved on a column and a question being
    // written on a table
    name: "db-schema",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["12a-db-schema-workspaces"]);
      await f.getByRole("button", { name: "Column memberships.role" }).waitFor();
      await settle(page, 600);
      await f.getByRole("button", { name: "Column memberships.role" }).click();
      await f
        .getByRole("textbox", { name: "Comment" })
        .fill("Text with a check constraint: we add roles more often than we think.");
      await f.getByRole("button", { name: "Add comment" }).click();
      await settle(page, 200);
      await f.getByRole("button", { name: "Table invitations" }).click();
      await f.getByRole("button", { name: "Question", exact: true }).click();
      await f.getByRole("textbox", { name: "Comment" }).fill("Is an accepted invitation kept, or deleted?");
      await settle(page);
      await shot("db-schema-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // the frames of a design, a comment pinned to an element of one and a
    // frame approved
    name: "canvas",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["12b-canvas-wizard"]);
      await f.locator(".frame").first().waitFor();
      await settle(page, 600);
      const pin = async (frame, selector, text) => {
        await f.locator('.tools [data-tool="comment"]').click();
        await f.locator(`section[data-frame="${frame}"] .host`).locator(selector).click();
        await f.locator("#compose-body").fill(text);
        await f.locator("#compose-body").press("Enter");
        await settle(page, 200);
      };
      await pin("account", "#email", "Say why we ask for an email, and that it is optional.");
      await pin("done", "button.primary", "“Write your first note” says what happens next.");
      await f.locator('[data-row="welcome"] [data-mark="approved"]').click();
      await f.locator('[data-row="account"] [data-mark="changes"]').click();
      await settle(page);
      await shot("canvas-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // an edit showing against the draft, and a passage commented
    name: "email",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["11-email-beta"]);
      await f.locator('[data-draft="lumen"]').getByRole("button", { name: "Send" }).click();
      await f.locator('[data-pick-id="quarry"]').click();
      const quarry = f.locator('[data-draft="quarry"]');
      // select a passage of the message the way a reader would
      const select = (wanted) =>
        quarry.locator("[data-body]").evaluate((body, wanted) => {
          const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (node.parentElement.closest("del")) continue;
            const at = node.textContent.indexOf(wanted);
            if (at < 0) continue;
            body.focus();
            const range = document.createRange();
            range.setStart(node, at);
            range.setEnd(node, at + wanted.length);
            const selection = document.getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
            document.dispatchEvent(new Event("selectionchange"));
            return;
          }
        }, wanted);
      // an edit in place, tracked against the agent's words
      await select(
        "I wanted to reach out and let you know that we have been working hard on a brand new analytics experience, and we think it could be a great fit for Quarry.",
      );
      await page.keyboard.insertText(
        "You upvoted per-endpoint reporting on our roadmap board. It's built, and it opens as a beta on 6 October.",
      );
      // an instruction on a passage, being written in its popover, with the
      // edit above it still in view
      await f.locator(".sheet").evaluate((el) => el.scrollTo({ top: 300, behavior: "instant" }));
      await select("Would you be interested in joining the beta?");
      await f.locator("#pick button").click();
      await f.locator("[data-mark-text]").fill("Ask for a yes: “Shall I turn it on for Quarry?”");
      await settle(page);
      await shot("email-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // verdicts on the safe upgrades, a reason on the hold, a note being written
    name: "list",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["13-list-deps"]);
      for (const id of [1, 2, 3]) await f.locator(`[data-id="${id}"] button`, { hasText: "Accept" }).click();
      await f.locator('[data-id="6"] button', { hasText: "Reject" }).click();
      await f.locator('[data-note="6"]').fill("Wait for the stable release");
      await f.locator('[data-id="4"] button', { hasText: "Accept" }).click();
      await f.locator('[data-note="4"]').fill("Run the codemod in its own PR first");
      await f.locator('.pinrail-item[data-id="2"]').evaluate((el) => el.scrollIntoView({ block: "start" }));
      await settle(page);
      await shot("list");
      await shot("list-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    // two answers given, a follow-up opened by one of them, a comment being written
    name: "feedback",
    async run({ page, app, reviews, shot }) {
      const f = await openReview(page, app, reviews["14-feedback-pagination"]);
      await f.getByRole("radio", { name: /Cursor-based/ }).check();
      await f.getByRole("radio", { name: "100", exact: false }).first().check();
      await f.getByRole("radio", { name: "No", exact: true }).check();
      await f.getByRole("radio", { name: /90 days/ }).check();
      const style = f.locator('[data-question="style"]');
      await style.getByRole("button", { name: "Add a comment" }).click();
      await style.getByLabel("Comment on this question").fill("Keep `page` working as an alias for one release");
      // the group's heading at the top, and its first question under it
      await f
        .locator(".question-group")
        .first()
        .evaluate((el) => el.scrollIntoView({ block: "start" }));
      await settle(page);
      await shot("feedback");
      await shot("feedback-view", page.locator("#plugin-frame"), { site: true });
    },
  },
  {
    name: "discard",
    async run({ page, app, reviews, shot }) {
      await openReview(page, app, reviews["16-list-cloud"]);
      await page
        .getByRole("button", { name: /Discard/ })
        .first()
        .click();
      await page
        .getByRole("dialog")
        .locator("textarea, input")
        .first()
        .fill("Staging-2 is the load-test cluster for the Q4 launch; keep it until November");
      await settle(page);
      await shot("discard");
    },
  },
  {
    // everything at once: what waits, what was decided, the plugins
    name: "palette",
    async run({ page, app, shot }) {
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.keyboard.press("Meta+k");
      const input = page.getByPlaceholder("Search reviews, plugins, actions…");
      await input.waitFor();
      await page.getByText("Recent decisions").waitFor();
      await page.waitForLoadState("networkidle");
      await settle(page, 400);
      await shot("palette");
    },
  },
  {
    name: "shortcuts",
    async run({ page, app, shot }) {
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.keyboard.press("?");
      await settle(page, 500);
      await shot("shortcuts");
    },
  },
  {
    // a new plugin looked at before it is installed: what it is, where from
    name: "install",
    async run({ page, app, shot }) {
      const dir = path.join(app.code, "ticket_triage");
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(app.code, { recursive: true });
      // written as a person would, by the command this checkout builds
      const cli = path.join(app.root, "cli");
      execFileSync("cargo", ["build", "--quiet", "--manifest-path", path.join(cli, "Cargo.toml")], {
        stdio: "inherit",
      });
      execFileSync(path.join(cli, "target", "debug", "pinrail"), ["plugins", "new", "ticket_triage", "--dir", dir], {
        stdio: "ignore",
      });
      const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
      fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify({ ...manifest, icon: "ticket" }, null, 2));
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.keyboard.press("Meta+,");
      await settingsSection(page, "Plugins").click();
      await page.getByRole("textbox", { name: "Search official plugins, or give a source path" }).fill(dir);
      await page.getByText("ticket_triage").first().waitFor();
      await settle(page, 500);
      await shot("install");
    },
  },
  {
    // the browser has no native side to find agents: the scene answers the
    // one call the section makes with agents in each state it shows
    name: "settings-agents",
    async run({ page, app, shot }) {
      await page.goto(`${app.ui}/#/`);
      await page.getByTestId("update-row").first().waitFor();
      await page.evaluate((agents) => {
        window.__TAURI_INTERNALS__ = {
          invoke: async (command) => {
            if (command === "agents_status") return agents;
            throw new Error(`${command} is not answered in screenshots`);
          },
        };
      }, AGENTS);
      await page.keyboard.press("Meta+,");
      await settingsSection(page, "Agents").click();
      await page
        .getByTestId(/^agent-/)
        .first()
        .waitFor();
      await settle(page, 500);
      // the settings dialog alone, without the app behind it
      await shot("settings-agents", page.getByRole("dialog", { name: "Settings", exact: true }));
    },
  },
  {
    name: "settings-browser",
    async run({ page, app, shot }) {
      await page.route("**/api/v1/browser/extensions", (route) =>
        route.fulfill({
          json: {
            extensions: [
              {
                id: "ext_chrome",
                name: "Pinrail",
                browser: "Chrome on macOS",
                origin: "chrome-extension://njhbicmfpplaomkcjfhilpoalfbcgkjp",
                scopes: [
                  "sessions:read",
                  "sessions:message",
                  "sessions:files",
                  "browser:link",
                  "terminals:attach",
                  "questions:answer",
                  "runs:control",
                  "items:write",
                ],
                created_at: "2026-12-10T10:15:00Z",
                last_used_at: "2026-12-16T08:40:00Z",
              },
            ],
          },
        }),
      );
      await page.goto(`${app.ui}/#/`);
      await page.getByTestId("update-row").first().waitFor();
      await page.keyboard.press("Meta+,");
      await settingsSection(page, "Browser").click();
      await page.getByText("Chrome on macOS").click();
      await settle(page, 500);
      await shot("settings-browser", page.getByRole("dialog", { name: "Settings", exact: true }));
    },
  },
  {
    // the setup, from its welcome to its last screen: the agents found, the
    // setting-up screen with the command off the PATH, and the first session.
    // The desktop app's native side is answered here, as a computer with
    // three agents and a shell that does not find the command yet; the
    // folders the last screen offers are the scene's, not this computer's.
    name: "setup",
    async run({ page, app, shot }) {
      await page.route("**/api/v1/folders/recent", (route) =>
        route.fulfill({
          json: {
            folders: [
              ["acme-api", "acme/api", "main"],
              ["acme-web", "acme/web", "main"],
              ["northwind-infra", "northwind/infra", "providers"],
            ].map(([name, repo, branch]) => ({
              folder: `/Users/maya/code/${name}`,
              repo,
              branch,
              exists: true,
              used_at: new Date(NOW).toISOString(),
              agent: null,
            })),
          },
        }),
      );
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.evaluate((agents) => {
        // the command is installed, and a new terminal does not find it
        // until its folder is added to the PATH
        const cli = {
          mode: "link",
          bundled: "/Applications/Pinrail.app/Contents/MacOS/pinrail",
          link: "/Users/maya/.local/bin/pinrail",
          installed: true,
          outdated: false,
          occupied_by: null,
          runs: null,
          dir_on_path: false,
          profile: "/Users/maya/.zshrc",
          profile_line: 'export PATH="$HOME/.local/bin:$PATH"',
        };
        window.__TAURI_INTERNALS__ = {
          invoke: async (command, args) => {
            if (command === "agents_status") return agents;
            if (command === "connect_agent") {
              const agent = agents.find((a) => a.id === args.id);
              agent.state = agent.skill_state = "connected";
              agent.integration.state = "current";
              return agents;
            }
            if (command === "notification_status" || command === "request_notifications") return null;
            if (command === "cli_status" || command === "install_cli") return cli;
            if (command === "add_cli_to_path") {
              cli.dir_on_path = true;
              return cli;
            }
            throw new Error(`${command} is not answered in screenshots`);
          },
        };
      }, SETUP_AGENTS);
      await page.keyboard.press("Meta+k");
      await page.getByRole("combobox").fill("Set up Pinrail");
      await page.getByRole("option", { name: /Set up Pinrail/ }).click();
      const setup = page.getByRole("dialog", { name: "Set up Pinrail" });
      await setup.getByRole("heading", { name: "Welcome to Pinrail" }).waitFor();
      await setup.getByTestId("setup-summary").waitFor();
      await page.mouse.move(5, 5);
      await settle(page, 600);
      await shot("setup-welcome", setup);

      await setup.getByRole("button", { name: /^Set up Pinrail/ }).click();
      await setup.getByRole("button", { name: /^Add it to / }).waitFor();
      await page.mouse.move(5, 5);
      await settle(page, 600);
      await shot("setup-path", setup);

      await setup.getByRole("button", { name: /^Add it to / }).click();
      await setup.getByRole("button", { name: "Continue" }).waitFor();
      await page.mouse.move(5, 5);
      await settle(page, 600);
      await shot("setup-done", setup);

      await setup.getByRole("button", { name: "Continue" }).click();
      await setup
        .getByRole("button", { name: /^Start with: / })
        .first()
        .waitFor();
      await page.mouse.move(5, 5);
      await settle(page, 600);
      await shot("setup-start", setup);
      await page.keyboard.press("Escape");
    },
  },
  {
    // `pinrail-sdk dev` on Ship it?, the React plugin the docs build: Ship
    // chosen and a note written, so the shell shows the status and the draft
    name: "dev-shell",
    async run({ page, app, theme, shot }) {
      const dir = path.join(app.root, "docs", "examples", "ship-it", "react");
      if (!fs.existsSync(path.join(dir, "view", "index.html"))) {
        throw new Error(`${dir} has no view: run npm ci && npm run build there`);
      }
      const port = await freePort();
      const bin = path.join(app.root, "sdk", "bin", "pinrail-sdk.mjs");
      const shell = spawn(process.execPath, [bin, "dev", dir, "--port", String(port), "--no-open"], {
        stdio: "ignore",
      });
      try {
        const url = `http://127.0.0.1:${port}/`;
        for (let i = 0; !(await fetch(`${url}dev/manifest`).catch(() => null))?.ok; i++) {
          if (i > 100) throw new Error("pinrail-sdk dev did not start");
          await settle(page, 100);
        }
        // the shell keeps its own theme, dark until it is switched
        await page.addInitScript((theme) => localStorage.setItem("pinrail-shell:theme", theme), theme);
        await page.goto(url);
        const view = page.frameLocator("#frame");
        await view.getByRole("group", { name: "Verdict" }).getByRole("button", { name: /Ship/ }).click();
        await view.locator("textarea").fill("Watch the canary for an hour after it goes out");
        await page.waitForLoadState("networkidle");
        await settle(page, 600);
        await shot("dev-shell");
      } finally {
        shell.kill();
      }
    },
  },
  {
    // the blog post "Review the architecture first, then the diff": its sample
    // change of 39 files
    // in the app, with the removed endpoint selected and commented. The
    // review is created here, not seeded from fixtures/, so the docs' shots
    // stay as they are. It runs only with --out, since no docs page shows
    // it and the post keeps its own copy, and the sample it reads is in
    // agent-docs, which is not committed:
    //   mise run screenshots -- --only blog- --no-build \
    //     --out "$PWD/agent-docs/blog-code-reviews/app-shots"
    name: "blog-change-map",
    async run({ page, app, shot }) {
      if (!process.argv.includes("--out")) return;
      const id = await blogReview(app);
      await page.setViewportSize({ width: 1600, height: 920 });
      const f = await openReview(page, app, id);
      await f.locator(".cm-part").first().waitFor();
      await closeDiff(f);
      await f.locator('[data-node="csv-endpoint"]').click();
      await f
        .getByPlaceholder("Add a comment")
        .fill(
          "Keep this endpoint for one more release, with a Deprecation header. The finance team's nightly script still calls it.",
        );
      await f.getByPlaceholder("Add a comment").press("Enter");
      await settle(page, 700);
      await shot("blog-change-map");
    },
  },
  {
    // the same post's closing shot: the change map in Settings › Plugins,
    // installed from the app's official plugins, with its details open and
    // its skill turned on
    name: "blog-plugins",
    async run({ page, app, shot }) {
      if (!process.argv.includes("--out")) return;
      await page.setViewportSize({ width: 1400, height: 860 });
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.keyboard.press("Meta+,");
      await settingsSection(page, "Plugins").click();
      await page.getByRole("button", { name: "Details of change-map" }).click();
      // its skill turned on: the row's mark shows it, and so does its switch
      const skill = page.getByRole("switch", { name: "Skill of change-map" });
      if ((await skill.getAttribute("aria-checked")) !== "true") await skill.click();
      await page.getByTestId("plugin-has-skill").getByText("skill").waitFor();
      await page.getByRole("button", { name: "Send a sample" }).scrollIntoViewIfNeeded();
      // away from the button, so that its tooltip is closed
      await page.mouse.move(5, 600);
      await page.waitForLoadState("networkidle");
      await settle(page, 500);
      await shot("blog-plugins");
    },
  },
  {
    // the Work items page: a plan nested under its item, with one step done,
    // one in progress and two waiting for it, and the step in progress open
    // in the panel with its dependencies
    name: "work-items",
    async run({ page, app, shot }) {
      await page.goto(`${app.ui}/#/items`);
      await page.getByTestId("item-row").first().waitFor();
      const key = (await app.api("GET", "/api/v1/items?repo=acme/api")).items.find((i) =>
        i.title.startsWith("Answer 429"),
      ).key;
      // tall enough for the item's question, its sessions and the agent's
      // comment under its description
      await page.setViewportSize({ width: 1440, height: 1180 });
      await page.goto(`${app.ui}/#/items?open=${key}`);
      await page.getByTestId("item-panel").waitFor();
      await page.mouse.move(5, 600);
      await settle(page, 500);
      await shot("work-items");
      // the landing page's, cut under the agent's comment
      await shot("work-items-site", page, { site: true, clip: { x: 0, y: 0, width: 1440, height: 975 } });
      await page.setViewportSize({ width: 1440, height: 900 });
    },
  },
  {
    // a session's page: its thread at the end, with a question about a diff,
    // a note with a chart and a decided review, and its details beside it,
    // with its work items, its two stages and its reviews unfolded
    name: "session-details",
    async run({ page, app, shot }) {
      await page.goto(`${app.ui}/#/sessions/claude-code/3c8d1f60-2b7a-4e19-8f05-9d4c6a1e7b23`);
      await page.getByTestId("finished").last().waitFor();
      const details = page.getByRole("complementary", { name: "Session details" });
      // a scene before this one may have hidden the details, which the app remembers
      await settle(page, 600);
      if (!(await details.isVisible())) await page.keyboard.press("Meta+Shift+B");
      await details.waitFor();
      const reviews = details.getByRole("button", { name: /^Reviews · \d+$/ });
      if ((await reviews.getAttribute("aria-expanded")) !== "true") await reviews.click();
      await page.getByTestId("question-set").last().scrollIntoViewIfNeeded();
      await page.mouse.move(5, 890);
      await settle(page, 600);
      await shot("session-details");
    },
  },
  {
    // the quick add dialog over a session's thread: the session's repository
    // chosen, and a description that names another item
    name: "quick-add",
    async run({ page, app, shot }) {
      const key = (await app.api("GET", "/api/v1/items?repo=acme/api")).items.find((i) =>
        i.title.startsWith("Answer 429"),
      ).key;
      await page.goto(`${app.ui}/#/sessions/claude-code/3c8d1f60-2b7a-4e19-8f05-9d4c6a1e7b23`);
      await page.getByTestId("finished").last().waitFor();
      await page.keyboard.press("Meta+Shift+C");
      const dialog = page.getByRole("dialog", { name: "Add a work item" });
      await dialog.getByRole("textbox", { name: "What needs to be done?" }).fill("Log the keys that hit the limit");
      await dialog
        .getByRole("textbox", { name: "Description" })
        .fill(`Count each key that gets a 429 from ${key}, so that support can see who is throttled.`);
      await page.mouse.move(5, 890);
      await settle(page, 500);
      // the dialog and the thread around it, without the sidebars
      await shot("quick-add", page, { clip: { x: 250, y: 0, width: 900, height: 420 } });
    },
  },
  {
    // the Projects section of Settings: two projects of several
    // repositories, and the repositories in no project below them
    name: "projects",
    async run({ page, app, shot }) {
      await withProjects(app, async () => {
        await page.goto(`${app.ui}/#/projects`);
        await page.getByTestId("project-group").first().waitFor();
        await page.mouse.move(5, 600);
        await settle(page, 500);
        await shot("projects", page.getByRole("dialog", { name: "Settings", exact: true }));
      });
    },
  },
  {
    // each scheme shows a bundled theme, so the page shows what a theme does
    name: "themes",
    async run({ page, app, shot }) {
      await app.api("PATCH", "/api/v1/settings", {
        appearance: { dark_theme: "nord", light_theme: "solarized-light" },
      });
      await page.goto(`${app.ui}/#/`);
      await inboxRows(page);
      await page.keyboard.press("Meta+,");
      await settingsSection(page, "Appearance").click();
      await settle(page, 500);
      await shot("themes");
      await app.api("PATCH", "/api/v1/settings", {
        appearance: { dark_theme: "dark", light_theme: "light" },
      });
    },
  },
  ...[
    ["general", "General"],
    ["notifications", "Notifications"],
    ["terminal", "Terminal"],
    ["plugins", "Plugins"],
  ].map(([section, label]) => ({
    name: `settings-${section}`,
    async run({ page, app, shot }) {
      await page.goto(`${app.ui}/#/`);
      await page.getByTestId("update-row").first().waitFor();
      await page.keyboard.press("Meta+,");
      await settingsSection(page, label).click();
      await settle(page, 500);
      // the settings dialog alone, without the app behind it
      await shot(`settings-${section}`, page.getByRole("dialog", { name: "Settings", exact: true }));
    },
  })),
  {
    // the person's own terminals, under a session, and the menu of folders
    name: "terminal-panel",
    async run({ page, app, shot }) {
      const folder = terminalFolder();
      const opened = [];
      await page.setViewportSize({ width: 1180, height: 820 });
      try {
        await withRunningAgent(page, app, async (session) => {
          for (let i = 0; i < 2; i++)
            opened.push(await app.api("POST", "/api/v1/shells", { folder, repo: "acme/api", cols: 120, rows: 14 }));
          await page.goto(`${app.ui}/#/sessions/${session.agent}/${session.id}`);
          await page.getByRole("tablist", { name: "Session view" }).getByRole("tab", { name: "Summary" }).click();
          // the session's details stay out of the picture
          const details = page.getByRole("complementary", { name: "Session details" });
          await settle(page, 800);
          const hid = await details.isVisible();
          if (hid) {
            await page.keyboard.press("Meta+Shift+B");
            await details.waitFor({ state: "hidden" });
          }
          const panel = page.getByRole("region", { name: "Terminals" });
          if (!(await panel.isVisible())) await page.keyboard.press("Meta+J");
          const tabs = panel.getByRole("tab");
          const type = (at, line) => typeInTerminal(page, panel, at, line);
          await type(0, "tail -f log/development.log");
          await tabs.nth(0).getByText("tail -f").waitFor();
          await type(1, "git status --short");
          await page.keyboard.type("git diff --stat\n");
          await page.mouse.move(5, 5);
          await settle(page, 1200);
          await shot("terminal-panel");

          // the recent folders of the scene, not those of this computer
          await page.route(/\/api\/v1\/folders\/recent/, (route) =>
            route.fulfill({
              json: {
                folders: ["helpdesk", "web-app", "billing"].map((name) => ({
                  folder: `/Users/maya/code/${name}`,
                  repo: null,
                  branch: null,
                  exists: true,
                  used_at: NOW,
                })),
              },
            }),
          );
          // Choose a folder… shows in the app alone
          await page.evaluate(() => (window.__TAURI_INTERNALS__ = {}));
          await panel.getByRole("button", { name: "New terminal in…" }).click();
          const menu = page.getByRole("menu", { name: "New terminal in" });
          await menu.waitFor();
          await page.mouse.move(5, 5);
          await settle(page, 500);
          await page.evaluate(() => delete window.__TAURI_INTERNALS__);
          const box = await menu.boundingBox();
          const bar = await panel.boundingBox();
          await shot("terminal-menu", page, {
            clip: {
              x: Math.round(bar.x),
              y: Math.round(bar.y),
              width: Math.round(box.x + box.width + 24 - bar.x),
              height: Math.round(box.y + box.height + 16 - bar.y),
            },
          });
          await page.keyboard.press("Escape");
          if (hid) {
            await page.locator(".app-main").focus();
            await page.keyboard.press("Meta+Shift+B");
            await details.waitFor();
          }
        });
      } finally {
        await page.unroute(/\/api\/v1\/folders\/recent/);
        for (const { terminal } of opened) await app.api("DELETE", `/api/v1/shells/${terminal}`).catch(() => {});
        await page.setViewportSize({ width: 1440, height: 900 });
      }
    },
  },
  {
    // the inbox filtered to one repository that has a notification of every
    // kind: the All tab, and the Updates under what waits
    name: "inbox-rows",
    async run({ page, app, shot }) {
      await page.setViewportSize({ width: 1100, height: 1500 });
      try {
        await withNotifications(page, app, async () => {
          await page.goto(`${app.ui}/#/?repo=${encodeURIComponent(INBOX_REPO)}`);
          const waiting = page.getByRole("region", { name: "Waiting on you" });
          const updates = page.getByRole("region", { name: "Updates" });
          await waiting.getByTestId("review-row").first().waitFor();
          await updates.getByTestId("update-row").first().waitFor();
          // two rows that the person has read, without their dot
          for (const title of ["Send payment reminders", "Add a currency column to the export"])
            await page.getByRole("button", { name: `Mark as read: ${title}` }).click({ force: true });
          await page
            .getByRole("button", { name: "Mark as unread: Send payment reminders" })
            .waitFor({ state: "attached" });
          await page.mouse.move(5, 5);
          await settle(page, 700);
          const main = await page.locator(".app-main").boundingBox();
          const third = await updates.getByTestId("update-row").nth(2).boundingBox();
          // the page's head, what waits, and the first updates under it
          await shot("inbox-all", page, {
            clip: {
              x: Math.round(main.x),
              y: 0,
              width: Math.round(1100 - main.x),
              height: Math.round(third.y + third.height + 12),
            },
          });
          await shot("inbox-updates", updates);
        });
      } finally {
        await page.setViewportSize({ width: 1440, height: 900 });
      }
    },
  },
  {
    // the Work items list alone, in a narrow window: with each
    // repository's next item marked, and with a search that matches in
    // titles, a description and a comment
    name: "work-items-list",
    async run({ page, app, shot }) {
      await page.setViewportSize({ width: 1040, height: 760 });
      await app.api("PATCH", "/api/v1/settings", { items: { show_next: true } });
      try {
        await page.goto(`${app.ui}/#/items`);
        await page.getByTestId("item-row").first().waitFor();
        await page.getByText("Next", { exact: true }).first().waitFor();
        await page.mouse.move(5, 750);
        await settle(page, 500);
        // the list, without the sidebar, down to its last row
        const list = async () => {
          const last = await page.getByTestId("item-row").last().boundingBox();
          const main = await page.locator(".app-main").boundingBox();
          return {
            x: Math.round(main.x),
            y: 0,
            width: Math.round(1040 - main.x),
            height: Math.min(760, Math.round(last.y + last.height + 20)),
          };
        };
        await shot("work-items-next", page, { clip: await list() });

        await page.getByRole("searchbox").first().fill("requests");
        await page.getByTestId("item-snippet").first().waitFor();
        await page.mouse.move(5, 750);
        await settle(page, 500);
        await shot("work-items-search", page, { clip: await list() });
      } finally {
        await app.api("PATCH", "/api/v1/settings", { items: { show_next: false } });
        await page.setViewportSize({ width: 1440, height: 900 });
      }
    },
  },
  {
    // starting an agent on a work item: the Start button in an item's
    // panel, and Add and start in the quick add. No agent is started. The
    // button names the agent this computer has, so the scene needs one that
    // Pinrail can start.
    name: "item-start",
    async run({ page, app, shot }) {
      // a build that still has the switch for running agents needs it on
      const settings = await app.api("GET", "/api/v1/settings");
      const switched = settings.labs?.runtime === false;
      if (switched) await app.api("PATCH", "/api/v1/settings", { labs: { runtime: true } });
      await page.setViewportSize({ width: 1180, height: 760 });
      try {
        const key = (await app.api("GET", "/api/v1/items?repo=acme/web")).items.find((i) =>
          i.title.startsWith("Dark mode flickers"),
        ).key;
        await page.goto(`${app.ui}/#/items?open=${key}`);
        const panel = page.getByTestId("item-panel");
        await panel.waitFor();
        await panel
          .getByRole("button", { name: /^(Start |Choose a folder)/ })
          .first()
          .waitFor();
        await page.mouse.move(5, 750);
        await settle(page, 500);
        // the top of the panel: the item, its status, the Start button and
        // the description, which is the agent's task
        const box = await panel.boundingBox();
        const next = await panel
          .getByText(/^Dependencies/i)
          .first()
          .boundingBox();
        await shot("item-start", page, {
          clip: { x: Math.round(box.x), y: 0, width: Math.round(box.width), height: Math.round(next.y - 14) },
        });

        // the quick add, over a session's thread, as the quick-add scene has it
        await page.goto(`${app.ui}/#/sessions/claude-code/3c8d1f60-2b7a-4e19-8f05-9d4c6a1e7b23`);
        await page.getByTestId("finished").last().waitFor();
        await page.keyboard.press("Meta+Shift+C");
        const dialog = page.getByRole("dialog", { name: "Add a work item" });
        await dialog.getByRole("textbox", { name: "What needs to be done?" }).fill("Log the keys that hit the limit");
        await dialog
          .getByRole("textbox", { name: "Description" })
          .fill(`Count each key that gets a 429, so that support can see who is throttled.`);
        await dialog.getByRole("button", { name: /^Add and start/ }).waitFor();
        await page.mouse.move(5, 750);
        await settle(page, 500);
        const quick = await dialog.boundingBox();
        await shot("quick-add-start", page, {
          clip: {
            x: Math.round(quick.x - 24),
            y: Math.round(quick.y - 24),
            width: Math.round(quick.width + 48),
            height: Math.round(quick.height + 48),
          },
        });
        await page.keyboard.press("Escape");
      } finally {
        if (switched) await app.api("PATCH", "/api/v1/settings", { labs: { runtime: false } });
        await page.setViewportSize({ width: 1440, height: 900 });
      }
    },
  },
  {
    // a session whose agent Pinrail runs: its split view and its terminal,
    // its menu, and the New session page
    name: "session-run",
    async run({ page, app, shot }) {
      await page.setViewportSize({ width: 960, height: 820 });
      try {
        await withRunningAgent(page, app, async (session) => {
          await page.goto(`${app.ui}/#/sessions/${session.agent}/${session.id}`);
          await page.getByRole("button", { name: "Hide sidebar" }).click();
          try {
            const views = page.getByRole("tablist", { name: "Session view" });
            // the terminal has the room: the session's details stay hidden
            const details = page.getByRole("complementary", { name: "Session details" });
            await views.waitFor();
            await settle(page, 800);
            const hid = await details.isVisible();
            if (hid) {
              await page.keyboard.press("Meta+Shift+B");
              await details.waitFor({ state: "hidden" });
            }
            /** Shows a view with the terminal, at this window's size and live. */
            const show = async (view) => {
              await views.getByRole("tab", { name: view }).click();
              await page.getByTestId("terminal-bar").waitFor();
              // the terminal takes the size of this window, as it does for
              // the person who clicks it
              const typing = () =>
                page.evaluate(() =>
                  /You are typing/.test(document.querySelector('[data-testid="terminal-bar"]')?.textContent ?? ""),
                );
              // a click before the terminal's stream is live is dropped, as
              // the app means it to be: click until it has taken
              for (const end = Date.now() + 30_000; !(await typing());) {
                if (Date.now() > end) throw new Error("the terminal did not take control");
                await page.locator(".terminal-surface").click();
                await page.waitForTimeout(400);
              }
              await page.mouse.move(5, 5);
              await settle(page, 1200);
            };
            await show("Split view");
            await shot("session-split");
            // a shorter window, so that the bar under the terminal is in the picture
            await page.setViewportSize({ width: 960, height: 600 });
            await show("Terminal");
            await shot("session-terminal");
            await page.setViewportSize({ width: 960, height: 820 });

            // the session's menu, under its header
            await views.getByRole("tab", { name: "Summary" }).click();
            await page.getByRole("button", { name: "Session actions" }).click();
            const menu = page.getByRole("menu").last();
            await menu.waitFor();
            await settle(page, 400);
            const box = await menu.boundingBox();
            await shot("session-menu", page, {
              clip: { x: 0, y: 0, width: 700, height: Math.round(box.y + box.height + 20) },
            });
            await page.keyboard.press("Escape");
            // the app remembers that the details are hidden: shown again,
            // for the scenes that follow
            if (hid) {
              await page.keyboard.press("Meta+Shift+B");
              await details.waitFor();
            }
          } finally {
            await page.getByRole("button", { name: "Show sidebar" }).click();
          }

          // the New session page
          await page.goto(`${app.ui}/#/sessions/new`);
          const message = page.getByRole("textbox", { name: "First message" });
          await message.waitFor();
          await page.getByRole("button", { name: /^Agent: Claude Code/ }).waitFor();
          // the folder of the scene, not one this computer's agents worked in
          await page.getByRole("button", { name: /^Folder: / }).click();
          await page.getByLabel("Folder", { exact: true }).fill(RUN_FOLDER);
          await page.getByRole("option", { name: /Use this folder/ }).dispatchEvent("mousedown");
          await page.getByRole("button", { name: `Folder: ${RUN_FOLDER}` }).waitFor();
          await message.fill("Add cursor pagination to the orders endpoint, and keep the offset parameter working.");
          await page.mouse.move(5, 5);
          await settle(page, 600);
          const main = await page.locator(".app-main").boundingBox();
          await shot("new-session", page, {
            clip: { x: Math.round(main.x), y: 150, width: Math.round(960 - main.x), height: 330 },
          });
        });
      } finally {
        await page.setViewportSize({ width: 1440, height: 900 });
      }
    },
  },
  {
    // the sidebar with a session under each state, beside the header of
    // one whose agent works; messages waiting for that agent; and a
    // session with everything a session holds
    name: "session-states",
    async run({ page, app, shot }) {
      await withReportedSessions(page, app, async (session, full) => {
        // a narrow window, so that the picture reads at the width of a docs
        // page, and the sidebar with one repository's sessions under their states
        await page.setViewportSize({ width: 920, height: 860 });
        await app.api("PATCH", "/api/v1/settings", {
          sidebar: { sessions: { grouping: "status", repos: ["acme/api"] } },
        });
        await page.goto(`${app.ui}/#/sessions/${session.agent}/${session.id}`);
        const sidebar = page.getByTestId("sidebar-scroll");
        const stopped = sidebar.getByText("Rename the billing", { exact: false }).first();
        await stopped.waitFor();
        await page.getByTestId("presence-chip").waitFor();
        await page.mouse.move(700, 850);
        await settle(page, 600);
        // the sidebar down to its last session, and the header with its chip
        const last = await stopped.boundingBox();
        await shot("session-states", page, {
          clip: { x: 0, y: 0, width: 920, height: Math.round(last.y + last.height + 28) },
        });

        for (const text of [
          "Keep the offset parameter until the mobile app has moved.",
          "When the tests pass, open a pull request and ask me to review it.",
        ])
          await app.api("POST", `/api/v1/sessions/${session.agent}/${session.id}/messages`, { text });
        const waiting = page.getByRole("list", { name: "Messages waiting for the agent" });
        await waiting.getByRole("listitem").nth(1).waitFor();
        await settle(page, 600);
        // the end of the thread and the message box under it
        const queue = await waiting.boundingBox();
        const top = Math.round(queue.y - 84);
        await shot("session-messages", page, {
          clip: { x: Math.round(queue.x - 28), y: top, width: Math.round(queue.width + 56), height: 860 - top },
        });

        // the full session: its header, its thread and its details, without
        // the sidebar, in a window tall enough for the whole thread
        await page.setViewportSize({ width: 1060, height: 1500 });
        await page.goto(`${app.ui}/#/sessions/${full.agent}/${full.id}`);
        await page.getByRole("button", { name: "Hide sidebar" }).click();
        try {
          await page.getByRole("img", { name: "Exports a minute, before and with the limit" }).waitFor();
          await page.getByTestId("question-set").last().waitFor();
          const details = page.getByRole("complementary", { name: "Session details" });
          if (!(await details.isVisible())) await page.keyboard.press("Meta+Shift+B");
          await details.waitFor();
          // the whole note, with its chart, and a window that ends under the thread
          await page.getByTestId("note").last().getByRole("button", { name: "Show more" }).click();
          await settle(page, 400);
          const end = await page.locator(".thread-items > *").last().boundingBox();
          await page.setViewportSize({ width: 1060, height: Math.round(end.y + end.height + 190) });
          await page.mouse.move(5, 5);
          await settle(page, 800);
          await shot("session-work");
        } finally {
          await page.getByRole("button", { name: "Show sidebar" }).click();
        }
      });
    },
  },
  {
    // the landing page's hero: one app window, the same size in every
    // picture, on each page a visitor can click through to, with where the
    // window's own controls are, so the page can make them clickable. The
    // sidebar lists the sessions by repository without their reviews, and
    // holds the same sessions in every picture.
    name: "landing",
    async run({ page, app, reviews, shot }) {
      // the width the page shows the window at, so that its text is drawn
      // 1:1, and wide enough for the Work items page to show its list
      // beside the item
      const size = { width: 1280, height: 800 };
      const map = {};
      /** The boxes of these controls that the picture shows, as shares of the window. */
      const measure = async (key, locators) => {
        map[key] = {};
        for (const [name, locator] of Object.entries(locators)) {
          const b = await locator.boundingBox().catch(() => null);
          if (!b || b.y < 0 || b.y + b.height > size.height) continue;
          const share = (v, of) => Math.round((v / of) * 10000) / 100;
          map[key][name] = {
            x: share(b.x, size.width),
            y: share(b.y, size.height),
            w: share(b.width, size.width),
            h: share(b.height, size.height),
          };
        }
      };
      /**
       * For a page whose `region` scrolls: lays the page out tall enough to
       * show all of the region, takes the whole region as one picture, and
       * records where the region is in the window and where these controls
       * are in the picture, so that the page can scroll it like the app.
       * A region with little to scroll is left as the window shows it.
       */
      const scrollShot = async (name, region, scroller, controls = {}) => {
        const more = await scroller.evaluate((root) => {
          let most = 0;
          for (const el of [root, ...root.querySelectorAll("*")])
            most = Math.max(most, el.scrollHeight - el.clientHeight);
          return most;
        });
        if (more < 60) return false;
        const box = await region.boundingBox();
        await page.setViewportSize({ width: size.width, height: Math.min(size.height + more + 24, 4000) });
        await settle(page, 600);
        await still(300);
        await shot(`landing-${name}-scroll`, region, { site: true });
        const tall = await region.boundingBox();
        const share = (v, of) => Math.round((v / of) * 10000) / 100;
        const inside = {};
        for (const [control, locator] of Object.entries(controls)) {
          const b = await locator.boundingBox().catch(() => null);
          if (!b) continue;
          inside[control] = {
            x: share(b.x - tall.x, tall.width),
            y: share(b.y - tall.y, tall.height),
            w: share(b.width, tall.width),
            h: share(b.height, tall.height),
          };
        }
        map[name]["@scroll"] = {
          x: share(box.x, size.width),
          y: share(box.y, size.height),
          w: share(box.width, size.width),
          h: share(box.height, size.height),
          ratio: Math.round((tall.height / tall.width) * 10000) / 10000,
          controls: inside,
        };
        await page.setViewportSize(size);
        await settle(page, 400);
        return true;
      };
      // The sessions here are made now, and the clock is moved on to them,
      // while the fixtures' reviews and items are dated at NOW: their ages
      // are shown counted from NOW, as every other picture shows them.
      const still = async (ms = 500) => {
        await page.mouse.move(5, size.height - 10);
        await settle(page, ms);
        await page.evaluate((now) => {
          const ago = (ms) => {
            const m = Math.max(1, Math.round(ms / 60_000));
            return m < 60 ? `${m}m` : m < 24 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
          };
          for (const time of document.querySelectorAll("time[datetime]")) {
            const at = Date.parse(time.getAttribute("datetime"));
            if (!(at <= now)) continue;
            time.textContent = time.textContent.replace(/^\d+[smhd]\b/, ago(now - at));
          }
          // an age whose time is in its title, as a review's header gives it
          for (const el of document.querySelectorAll("[title]")) {
            const at = Date.parse(el.getAttribute("title"));
            if (!(at <= now) || !/^\d+[smhd] ago$/.test(el.textContent)) continue;
            el.textContent = `${ago(now - at)} ago`;
          }
        }, NOW);
      };
      const made = { reviews: [], items: [], projects: [], sessions: [] };
      /** Clears the notifications of reviews and sessions an earlier run made and deleted. */
      const sweep = async () => {
        const { notifications } = await app.api("GET", "/api/v1/notifications?limit=500");
        for (const n of notifications) {
          const about = n.subject?.[n.subject?.kind];
          if (n.done || !about || about.title || about.name || about.key) continue;
          await app.api("PUT", `/api/v1/notifications/${n.id}/done`).catch(() => {});
        }
      };
      await sweep();
      await page.setViewportSize(size);
      // The inbox shows one project: a question, a permission and reviews in
      // several plugins wait on the person, with updates under them.
      const shown = ["acme/web", "acme/helpdesk", "tern/web", "pinrail/promo"];
      made.projects.push(
        (await app.api("POST", "/api/v1/projects", { name: "Launch", color: "orange", repos: shown })).id,
      );
      // The inbox lists what happened last first. The permission request
      // comes before the reviews made below, so that it shows under them.
      const waiting = { agent: "codex", id: "7d1c5e93-2b48-4a6f-9e07-c3b8a1f45d26" };
      made.sessions.push(waiting);
      const waitingOrigin = { repo: "acme/web", ref: "checkout-snapshots", folder: "/Users/maya/code/acme-web" };
      const report = (body) =>
        app.api("POST", `/api/v1/sessions/${waiting.agent}/${waiting.id}/reports`, { ...body, origin: waitingOrigin });
      await report({ event: "started" });
      await report({ event: "prompt", detail: { prompt: "Update the checkout snapshots for the new pricing table." } });
      await app.api("POST", `/api/v1/sessions/${waiting.agent}/${waiting.id}/status`, {
        kind: "start",
        text: "Update the checkout snapshots",
        origin: waitingOrigin,
      });
      await report({
        event: "needs_input",
        wait: "permission",
        detail: { tool: "Bash", summary: "npm run test:e2e -- --update-snapshots" },
      });
      const webhooks = JSON.parse(
        fs.readFileSync(path.join(app.root, "e2e", "screenshots", "fixtures", "10-review-webhooks.json"), "utf8"),
      );
      const codeReview = await app.api("POST", "/api/v1/reviews", {
        plugin: webhooks.plugin,
        title: "Retry failed webhook deliveries with exponential backoff",
        origin: { repo: "acme/helpdesk", workflow: "pr-review", ref: "#91" },
        requested_by: "claude",
        payload: webhooks.payload,
      });
      made.reviews.push(codeReview.id);
      // a list in place of the visual diff of the same repository; each run
      // seeds the reviews afresh, and this scene is the last to use it
      await app.api("DELETE", `/api/v1/reviews/${reviews["25-visual-diff-acme"]}`).catch(() => {});
      const deps = JSON.parse(
        fs.readFileSync(path.join(app.root, "e2e", "screenshots", "fixtures", "13-list-deps.json"), "utf8"),
      );
      const listReview = await app.api("POST", "/api/v1/reviews", {
        plugin: deps.plugin,
        title: "Dependency upgrades for acme/web",
        origin: { ...deps.origin, repo: "acme/web" },
        requested_by: deps.requested_by,
        payload: deps.payload,
      });
      made.reviews.push(listReview.id);
      // the sidebar lists the sessions of the three repositories the agents
      // work in, without their reviews
      await app.api("PATCH", "/api/v1/settings", {
        sidebar: { sessions: { show_reviews: false, repos: ["acme/api", "acme/web", "acme/helpdesk"] } },
      });
      // the runs are made now, and the clock moved on to them
      await page.clock.setFixedTime(Date.now() + 9 * 60_000);
      const runs = [];
      let claimed = null;
      try {
        for (const end = Date.now() + 60_000; (await app.api("GET", "/api/v1/runtime")).state !== "ready";) {
          if (Date.now() > end) throw new Error("the terminal host did not start");
          await new Promise((r) => setTimeout(r, 250));
        }
        const known = async (agent, agentSession) =>
          (await app.api("GET", "/api/v1/sessions?limit=500")).sessions.find(
            (k) => k.agent === agent && k.agent_session === agentSession,
          );
        // Three agents at work, each in Pinrail's terminal: the stand-ins in
        // stand-in/ draw each agent's screen. Codex and Antigravity name
        // their session themselves, with the ids their stand-ins give.
        const agents = [
          {
            key: "claude",
            agent: "claude-code",
            repo: "acme/api",
            ref: "export-limits",
            name: "Rate limit the export route",
            prompt:
              "Limit exports to 100 a minute for each API key, and answer 429 with Retry-After when a key goes over.",
            stages: [
              ["done", "Added a token bucket for each key"],
              ["done", "The four tests of the limiter pass"],
              ["start", "Run the whole suite and check the types"],
            ],
            note: "The export route had no limit of its own. I added a token bucket for each API key in `src/middleware/rate-limit.ts` and applied it to `/v1/exports` only, so the other routes keep the limits they have.",
            itemSpecs: [
              [
                "Rate limit the export route",
                "Answer `429` with `Retry-After` once a key starts 100 exports in a minute.",
              ],
              [
                "Log the keys that hit the limit",
                "Count each key that gets a `429`, so that support can see who is throttled.",
              ],
            ],
          },
          {
            key: "codex",
            agent: "codex",
            session: "0199c2a1-7e3b-7f20-9d41-5b8e3c6a2f17",
            repo: "acme/web",
            ref: "pricing-table",
            name: "Show the new pricing table at checkout",
            prompt: "Show the new pricing table on the checkout page, and update the checkout tests for it.",
            stages: [
              ["done", "Put the pricing table in the checkout"],
              ["done", "The 18 checkout tests pass"],
              ["start", "Update the checkout snapshots"],
            ],
            note: "The checkout showed its prices with `PriceSummary`. It now shows the `PricingTable` from the pricing page, with the plan and the billing interval the person chose.",
            itemSpecs: [
              [
                "Show the new pricing table at checkout",
                "Use the pricing page's table on the checkout page, with the plan the person chose.",
              ],
            ],
          },
          {
            key: "agy",
            agent: "antigravity",
            session: "3f6d9b2e-8a41-4c57-b0e3-91d7c5a2e468",
            repo: "acme/helpdesk",
            ref: "ticket-search",
            name: "Add a search box to the ticket list",
            prompt: "Add a search box to the ticket list that filters by subject and requester.",
            stages: [
              ["done", "Added the search box and its filter"],
              ["done", "The 21 ticket tests pass"],
              ["start", "Check the list with 2,000 tickets"],
            ],
            note: "The search box filters the list as you type, by subject and requester, and keeps the query in the URL, so that a search can be shared.",
            itemSpecs: [
              ["Search the ticket list", "Filter the ticket list by subject and requester as the person types."],
            ],
          },
        ];
        for (const a of agents) {
          a.folder = path.join(os.tmpdir(), "pinrail-screenshots", a.repo.split("/")[1]);
          a.origin = { repo: a.repo, ref: a.ref, folder: `/Users/maya/code/${a.repo.split("/")[1]}` };
          fs.mkdirSync(a.folder, { recursive: true });
          const started = await app.api("POST", "/api/v1/runs", {
            host: "local",
            agent: a.agent,
            folder: a.folder,
            cols: 100,
            rows: 30,
          });
          runs.push(started.session);
          let session = started.session;
          for (const end = Date.now() + 30_000; !session.agent_session;) {
            if (Date.now() > end) throw new Error(`${a.agent} did not name its session`);
            await new Promise((r) => setTimeout(r, 250));
            session = (await known(a.agent, a.session)) ?? session;
          }
          a.run = session;
          a.route = `/api/v1/sessions/${session.agent}/${session.agent_session}`;
          await app.api("POST", `${a.route}/reports`, {
            event: "prompt",
            origin: a.origin,
            detail: { prompt: a.prompt },
          });
          await app.api("PATCH", `/api/v1/sessions/${session.agent}/${session.id}`, { name: a.name });
          const as = { by: session.agent, session: session.agent_session };
          a.items = [];
          for (const [title, body] of a.itemSpecs) {
            const item = await app.api("POST", "/api/v1/items", { repo: a.repo, title, body, ...as }, "cli");
            await app.api("PATCH", `/api/v1/items/${item.key}`, { claim: "claim", ...as }, "cli");
            made.items.push(item.key);
            a.items.push(item.key);
          }
          for (const [kind, text] of a.stages.slice(0, 2))
            await app.api("POST", `${a.route}/status`, { kind, text, origin: a.origin });
          await app.api("POST", `${a.route}/status`, { kind: "note", text: a.note, origin: a.origin });
          for (const [kind, text] of a.stages.slice(2))
            await app.api("POST", `${a.route}/status`, { kind, text, origin: a.origin });
        }
        const [claude, , agy] = agents;
        // Claude Code's session also asks a question and sends a review
        for (const review of [
          {
            kind: "question",
            title: "Keep the old export limit for internal keys?",
            payload: {
              questions: [
                {
                  id: "q1",
                  question: "Keep the old export limit for internal keys?",
                  answer: "choice",
                  choices: ["Yes, keep it", "No, 100 a minute for every key"],
                  recommended: "Yes, keep it",
                },
              ],
            },
          },
          {
            plugin: "list",
            title: "Check the limiter before the pull request",
            payload: {
              summary: "Three things to confirm before I open the pull request.",
              groups: [
                {
                  title: "Before the pull request",
                  items: [
                    { id: 1, title: "429 answers carry Retry-After in seconds" },
                    { id: 2, title: "The limit counts exports started, not rows exported" },
                    { id: 3, title: "A key's bucket is kept in Redis, so every server shares it" },
                  ],
                },
              ],
            },
          },
        ]) {
          const sent = await app.api("POST", "/api/v1/reviews", {
            ...review,
            origin: claude.origin,
            requested_by: claude.run.agent,
            session: claude.run.agent_session,
            items: [claude.items[0]],
          });
          made.reviews.push(sent.id);
        }
        // Pi works on an item of acme/api's plan
        const pi = { agent: "pi", id: "pi-7c41e0b9d2" };
        const piOrigin = { repo: "acme/api", ref: "idle-sessions", folder: "/Users/maya/code/acme-api" };
        made.sessions.push(pi);
        const piRoute = `/api/v1/sessions/${pi.agent}/${pi.id}`;
        await app.api("POST", `${piRoute}/reports`, { event: "started", origin: piOrigin });
        await app.api("POST", `${piRoute}/status`, {
          kind: "start",
          text: "Expire idle sessions after 30 days",
          origin: piOrigin,
        });
        claimed = (await app.api("GET", "/api/v1/items?repo=acme/api")).items.find((i) =>
          i.title.startsWith("Expire idle sessions"),
        )?.key;
        if (claimed)
          await app.api("PATCH", `/api/v1/items/${claimed}`, { claim: "claim", by: pi.agent, session: pi.id }, "cli");

        const sidebar = page.getByTestId("sidebar-scroll");
        const entry = (s) => sidebar.locator(`a[href$="/sessions/${s.agent}/${s.id}"]`).first();
        const link = (name) => page.getByRole("link", { name: new RegExp(`^${name}`) }).first();
        const nav = () => ({
          inbox: link("Inbox"),
          items: link("Work items"),
          sessions: link("Sessions"),
          ...Object.fromEntries(agents.map((a) => [`${a.key}-summary`, entry(a.run)])),
        });
        /** Shows the stand-ins' temporary folders as the person's checkouts. */
        const ownFolders = () =>
          page.evaluate(
            (pairs) => {
              const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
              for (let n = walk.nextNode(); n; n = walk.nextNode())
                for (const [from, to] of pairs) if (n.nodeValue.includes(from)) n.nodeValue = to;
            },
            agents.map((a) => [a.folder, a.origin.folder]),
          );

        // the project's inbox, and each thing in it that waits on the person
        await page.goto(`${app.ui}/#/?project=${made.projects[0]}`);
        await inboxRows(page);
        await entry(agy.run).waitFor();
        await still();
        await shot("landing-inbox", page, { site: true });
        const inboxRow = (text) =>
          page.locator('[data-testid="review-row"], [data-testid="update-row"]').filter({ hasText: text }).first();
        const rows = {
          review: inboxRow("Retry failed webhook deliveries"),
          map: inboxRow("Dedup tickets on save"),
          list: inboxRow("Dependency upgrades"),
          canvas: inboxRow("Acme setup wizard"),
          video: inboxRow("Pinrail promo"),
          image: inboxRow("Empty inbox illustration"),
          question: inboxRow("Which Node version"),
          permission: inboxRow("Update the checkout snapshots"),
        };
        await measure("inbox", nav());
        // the pane that scrolls: the element with the most to scroll
        await page.evaluate(() => {
          let best = null;
          for (const el of document.querySelectorAll("*"))
            if (el.scrollHeight - el.clientHeight > (best ? best.scrollHeight - best.clientHeight : 0)) best = el;
          best?.setAttribute("data-landing-scroll", "");
        });
        const list = page.locator("[data-landing-scroll]");
        if (!(await scrollShot("inbox", list, list, rows))) await measure("inbox", { ...nav(), ...rows });

        // each of them, opened from the inbox
        for (const [name, id, act] of [
          [
            "review",
            codeReview.id,
            async (f) => {
              await f.locator("#card-3 button", { hasText: "Accept" }).click();
              await f.locator("#card-1 button", { hasText: "Accept" }).click();
            },
          ],
          ["map", reviews["27-change-map-dedup"]],
          ["list", listReview.id],
          ["canvas", reviews["12b-canvas-wizard"]],
          [
            "video",
            reviews["26-video-promo"],
            async (f) => {
              // a moment late in the video, where its picture is drawn
              await f.locator("#timeline[data-duration]").waitFor();
              await f.locator(".top").click({ position: { x: 2, y: 2 } });
              for (let i = 0; i < 6; i++) await page.keyboard.press("Shift+ArrowRight");
              // until the frame there is drawn, and the strip of frames under it
              await f
                .locator("video")
                .first()
                .evaluate(
                  (v) =>
                    new Promise((done) => {
                      const ready = () => v.readyState >= 2 && !v.seeking;
                      if (ready()) return done();
                      const check = () => ready() && done();
                      v.addEventListener("seeked", check);
                      v.addEventListener("loadeddata", check);
                      setTimeout(done, 15_000);
                    }),
                );
              await page.waitForTimeout(3000);
            },
          ],
          ["image", reviews["22-image-tern"]],
        ]) {
          const f = await openReview(page, app, id);
          if (act) await act(f);
          await still(1500);
          await shot(`landing-${name}`, page, { site: true });
          await measure(name, nav());
          await scrollShot(name, page.locator("#plugin-frame"), f.locator("body"));
        }
        // a question shows in its session's thread, with no plugin view
        await page.goto(`${app.ui}/#/reviews/${reviews["41-ask-codex"]}`);
        await page.getByText("Which Node versions should CI test against?").first().waitFor();
        await still(800);
        await shot("landing-question", page, { site: true });
        await measure("question", nav());
        const waited = await known(waiting.agent, waiting.id);
        await page.goto(`${app.ui}/#/sessions/${waited.agent}/${waited.id}`);
        await page.getByTestId("presence-chip").waitFor();
        await still(800);
        await shot("landing-permission", page, { site: true });
        await measure("permission", nav());

        // the Sessions page: every session
        await page.goto(`${app.ui}/#/sessions`);
        await page.getByTestId("session-row").first().waitFor();
        await still();
        await shot("landing-sessions", page, { site: true });
        const row = (title) => page.getByTestId("session-row").filter({ hasText: title }).first();
        await measure("sessions", {
          ...nav(),
          ...Object.fromEntries(agents.map((a) => [`${a.key}-summary@row`, row(a.name)])),
        });

        // the Work items page, with an item open beside the plan
        const key = (await app.api("GET", "/api/v1/items?repo=acme/api")).items.find((i) =>
          i.title.startsWith("Answer 429"),
        ).key;
        await page.goto(`${app.ui}/#/items?open=${key}`);
        await page.getByTestId("item-panel").waitFor();
        await page.getByTestId("item-row").first().waitFor();
        await still();
        // the item's age beside who added it, which is no <time>
        const added = (await app.api("GET", `/api/v1/items/${key}`)).created_at;
        await page.evaluate(
          ({ age }) => {
            const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
            for (let n = walk.nextNode(); n; n = walk.nextNode())
              if (/\b\d+d\b/.test(n.nodeValue) && n.parentElement?.textContent?.includes("Added by"))
                n.nodeValue = n.nodeValue.replace(/\b\d+d\b/, age);
          },
          { age: `${Math.max(1, Math.round((NOW - Date.parse(added)) / 60_000))}m` },
        );
        await shot("landing-items", page, { site: true });
        await measure("items", nav());
        // the Work items section's close-up: the page without the sidebar
        {
          const side = await page.getByTestId("sidebar-scroll").boundingBox();
          const left = side.x + side.width + 1;
          await shot("landing-work", page, {
            site: true,
            clip: { x: left, y: 37, width: size.width - left, height: size.height - 37 },
          });
        }

        // each agent's session in its three views, with its details open
        /** Opens the session's details, with its reviews unfolded. */
        const openDetails = async () => {
          const details = page.getByRole("complementary", { name: "Session details" });
          if (!(await details.isVisible())) await page.keyboard.press("Meta+Shift+B");
          await details.waitFor();
          const folded = details.getByRole("button", { name: /^Reviews/ }).first();
          await settle(page, 400);
          if ((await folded.count()) && (await folded.getAttribute("aria-expanded")) === "false") await folded.click();
        };
        for (const a of agents) {
          await page.goto(`${app.ui}/#/sessions/${a.run.agent}/${a.run.id}`);
          const views = page.getByRole("tablist", { name: "Session view" });
          await views.waitFor();
          await openDetails();
          await settle(page, 800);
          const tabs = {
            [`${a.key}-summary`]: views.getByRole("tab", { name: "Summary" }),
            [`${a.key}-terminal`]: views.getByRole("tab", { name: "Terminal" }),
            [`${a.key}-split`]: views.getByRole("tab", { name: "Split view" }),
          };
          for (const view of ["Summary", "Terminal", "Split view"]) {
            await views.getByRole("tab", { name: view }).click();
            if (view !== "Summary") {
              await page.getByTestId("terminal-bar").waitFor();
              const typing = () =>
                page.evaluate(() =>
                  /You are typing/.test(document.querySelector('[data-testid="terminal-bar"]')?.textContent ?? ""),
                );
              for (const end = Date.now() + 30_000; !(await typing());) {
                if (Date.now() > end) throw new Error("the terminal did not take control");
                await page.locator(".terminal-surface").click();
                await page.waitForTimeout(400);
              }
            }
            await ownFolders();
            await still(1200);
            const name = `${a.key}-${{ Summary: "summary", Terminal: "terminal", "Split view": "split" }[view]}`;
            await shot(`landing-${name}`, page, { site: true });
            await measure(name, { ...nav(), ...tabs });
            // the Run section's close-ups, without the sidebar: the terminal
            // alone, and the summary with the details beside it, which show
            // the session's work items and stages
            if (a.key === "claude" && view !== "Split view") {
              const side = await page.getByTestId("sidebar-scroll").boundingBox();
              const details = await page.getByRole("complementary", { name: "Session details" }).boundingBox();
              const left = side.x + side.width + 1;
              const right = view === "Summary" ? size.width : details.x;
              const top = 37;
              await shot(`landing-run-${view.toLowerCase()}`, page, {
                site: true,
                clip: { x: left, y: top, width: right - left, height: size.height - top },
              });
            }
          }
        }
      } finally {
        for (const s of runs) await app.api("DELETE", `/api/v1/sessions/${s.agent}/${s.id}`).catch(() => {});
        if (claimed) await app.api("PATCH", `/api/v1/items/${claimed}`, { claim: "release" }, "cli").catch(() => {});
        await page.clock.setFixedTime(NOW);
        for (const review of made.reviews) await app.api("DELETE", `/api/v1/reviews/${review}`).catch(() => {});
        for (const project of made.projects) await app.api("DELETE", `/api/v1/projects/${project}`).catch(() => {});
        for (const w of made.sessions) {
          const known = (await app.api("GET", "/api/v1/sessions?limit=500")).sessions.find(
            (k) => k.agent === w.agent && k.agent_session === w.id,
          );
          if (known) await app.api("DELETE", `/api/v1/sessions/${w.agent}/${known.id}`).catch(() => {});
        }
        for (const item of made.items) await app.api("DELETE", `/api/v1/items/${item}`).catch(() => {});
        await app.api("PATCH", "/api/v1/settings", { sidebar: { sessions: { show_reviews: true, repos: [] } } });
        await page.setViewportSize({ width: 1440, height: 900 });
      }
      fs.writeFileSync(
        path.join(app.root, "website", "src", "assets", "screenshots", "landing-map.json"),
        `${JSON.stringify(map, null, 2)}\n`,
      );
    },
  },
];
