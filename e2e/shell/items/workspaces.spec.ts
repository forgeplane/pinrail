// The workspace switcher: the selected workspace keeps every view to its
// repositories, and the keys, the palette and the switcher's menu select
// another, or all of them.

import { expect, test, type APIRequestContext, type Page } from "../fixtures";
import { core, createReview, sessionId, toast } from "../helpers";

const stamp = Date.now().toString(36);
const work = { repo: `ws-${stamp}/web`, review: `Work review ${stamp}`, item: `Work item ${stamp}` };
const home = { repo: `ws-${stamp}/blog`, review: `Home review ${stamp}`, item: `Home item ${stamp}` };

/** ⌃ with a digit on a Mac, and Alt elsewhere, where Ctrl with a digit opens a page. */
const workspaceKey = (page: Page, n: number) =>
  page.keyboard.press(`${process.platform === "darwin" ? "Control" : "Alt"}+Digit${n}`);

async function workspaces(request: APIRequestContext) {
  return ((await (await request.get(`${core}/api/v1/workspaces`)).json()) as { workspaces: { id: string }[] })
    .workspaces;
}

/** Every workspace but the first deleted, and All workspaces selected. */
async function reset(request: APIRequestContext) {
  await request.patch(`${core}/api/v1/settings`, { data: { workspaces: { selected: "all" } } });
  const [first, ...rest] = await workspaces(request);
  for (const w of rest) await request.delete(`${core}/api/v1/workspaces/${w.id}?move_to=${first.id}`);
}

test.beforeEach(({ request }) => reset(request));
test.afterAll(({ request }) => reset(request));

test("the selected workspace keeps the inbox and the work items to its repositories", async ({ page }) => {
  const request = page.request;
  for (const side of [work, home]) {
    await createReview(request, { title: side.review, origin: { repo: side.repo } });
    const added = await request.post(`${core}/api/v1/items`, {
      data: { repo: side.repo, title: side.item, by: "claude-code" },
    });
    expect(added.status(), await added.text()).toBe(201);
  }
  const made = await request.post(`${core}/api/v1/workspaces`, { data: { name: "Work" } });
  const { id } = (await made.json()) as { id: string };
  await request.put(`${core}/api/v1/repos/${encodeURIComponent(work.repo)}/workspace`, { data: { workspace_id: id } });

  await page.goto("/");
  const switcher = page.getByRole("button", { name: /^Workspace:/ });
  const main = page.getByRole("main");
  const reviews = main.getByText(new RegExp(`(Work|Home) review ${stamp}`));
  await expect(switcher).toHaveAccessibleName(/All workspaces/);
  await expect(reviews).toHaveCount(2);

  // the second workspace from its key: only its review, and a mark for the other one;
  // the key acts once the page has the list of workspaces, which shows nothing
  await expect(async () => {
    await workspaceKey(page, 2);
    await expect(switcher).toHaveAccessibleName(/^Workspace: Work, \d+ waiting in other workspaces/, {
      timeout: 1_000,
    });
  }).toPass();
  await expect(main.getByText(work.review)).toBeVisible();
  await expect(main.getByText(home.review)).toBeHidden();

  // the work items page too, and the choice outlasts a reload
  // the items of this test alone, among those other tests leave
  await page.goto(`/#/items?q=${stamp}`);
  await page.reload();
  await expect(main.getByText(work.item)).toBeVisible();
  await expect(main.getByText(home.item)).toBeHidden();

  // the switcher's menu selects the first workspace
  await switcher.click();
  await page.getByRole("menuitem", { name: /^Personal/ }).click();
  // and says it is closed again
  await expect(switcher).toHaveAttribute("aria-expanded", "false");
  // each workspace keeps its own filters, so the search is set again once
  // the switch is saved, which mounts the page again for Personal
  await expect(page).toHaveURL(/#\/items$/);
  await expect
    .poll(
      async () =>
        ((await (await request.get(`${core}/api/v1/settings`)).json()) as { workspaces: { selected: string } })
          .workspaces.selected,
    )
    .toBe("w_personal");
  await page.goto(`/#/items?q=${stamp}`);
  await expect(main.getByText(home.item)).toBeVisible();
  await expect(main.getByText(work.item)).toBeHidden();

  // the palette switches back, and the zero key shows every workspace
  await page.keyboard.press("ControlOrMeta+K");
  await page
    .getByRole("combobox", { name: "Search" })
    .or(page.getByRole("textbox", { name: "Search" }))
    .fill("Switch to Work");
  await page.getByRole("option", { name: /Switch to Work/ }).click();
  await expect(switcher).toHaveAccessibleName(/^Workspace: Work/);
  await workspaceKey(page, 0);
  await expect(switcher).toHaveAccessibleName(/All workspaces/);
  await expect(main.getByText(home.item)).toBeVisible();
  await expect(main.getByText(work.item)).toBeVisible();
});

test("a review opened from another workspace switches to it", async ({ page }) => {
  const request = page.request;
  const made = await request.post(`${core}/api/v1/workspaces`, { data: { name: "Work" } });
  const { id } = (await made.json()) as { id: string };
  const repo = `ws-${stamp}/link`;
  const review = await createReview(request, { title: `Linked review ${stamp}`, origin: { repo } });
  await request.put(`${core}/api/v1/repos/${encodeURIComponent(repo)}/workspace`, { data: { workspace_id: id } });
  await request.patch(`${core}/api/v1/settings`, { data: { workspaces: { selected: "w_personal" } } });

  await page.goto("/");
  const switcher = page.getByRole("button", { name: /^Workspace:/ });
  await expect(switcher).toHaveAccessibleName(/^Workspace: Personal/);
  // as a notification, a pinrail:// link or the CLI opens it
  await page.goto(`/#/reviews/${review.id}`);
  await expect(switcher).toHaveAccessibleName(/^Workspace: Work/);
  await expect(toast(page, "Switched to Work")).toBeVisible();
  // the sidebar lists it now, with the rest of the workspace
  await expect(page.getByRole("link", { name: `Linked review ${stamp}` })).toBeVisible();

  // switching away while its page stays open keeps the workspace chosen
  await switcher.click();
  await page.getByRole("menuitem", { name: /^Personal/ }).click();
  await expect(switcher).toHaveAccessibleName(/^Workspace: Personal/);
  await page.waitForTimeout(1000);
  await expect(switcher).toHaveAccessibleName(/^Workspace: Personal/);
});

test("a switch made on a session's page stays", async ({ page }) => {
  const request = page.request;
  const made = await request.post(`${core}/api/v1/workspaces`, { data: { name: "Work" } });
  const { id } = (await made.json()) as { id: string };
  const repo = `ws-${stamp}/session`;
  const agentSession = `ws-session-${stamp}`;
  const reported = await request.post(`${core}/api/v1/sessions/claude-code/${agentSession}/status`, {
    data: { text: "Working", kind: "start", origin: { repo } },
  });
  expect(reported.status(), await reported.text()).toBe(200);
  await request.put(`${core}/api/v1/repos/${encodeURIComponent(repo)}/workspace`, { data: { workspace_id: id } });
  await request.patch(`${core}/api/v1/settings`, { data: { workspaces: { selected: id } } });

  await page.goto(`/#/sessions/claude-code/${await sessionId(request, "claude-code", agentSession)}`);
  const switcher = page.getByRole("button", { name: /^Workspace:/ });
  await expect(switcher).toHaveAccessibleName(/^Workspace: Work/);
  await switcher.click();
  await page.getByRole("menuitem", { name: /^Personal/ }).click();
  await expect(switcher).toHaveAccessibleName(/^Workspace: Personal/);
  // the page reads itself again for the workspace, and the choice stays
  await page.waitForTimeout(1500);
  await expect(switcher).toHaveAccessibleName(/^Workspace: Personal/);
});

test("a new repository says which workspace it went into, and opens it to move it", async ({ page }) => {
  const request = page.request;
  const made = await request.post(`${core}/api/v1/workspaces`, { data: { name: "Work" } });
  const { id } = (await made.json()) as { id: string };
  await request.patch(`${core}/api/v1/settings`, { data: { workspaces: { selected: id } } });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Workspace: Work/ })).toBeVisible();

  const repo = `ws-${stamp}/fresh`;
  await createReview(request, { title: `Fresh review ${stamp}`, origin: { repo } });
  const said = toast(page, `${repo} was added to Personal`);
  await expect(said).toBeVisible();
  await said.getByRole("button", { name: "Move…" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("tab", { name: /Personal/, selected: true })).toBeVisible();
  await expect(dialog.getByText(repo)).toBeVisible();
});

test("each workspace keeps its own filters on the Work items page", async ({ page }) => {
  const request = page.request;
  const made = await request.post(`${core}/api/v1/workspaces`, { data: { name: "Work" } });
  expect(made.status()).toBe(201);
  await request.patch(`${core}/api/v1/settings`, { data: { workspaces: { selected: "w_personal" } } });

  await page.goto(`/#/items?q=personal-${stamp}`);
  const switcher = page.getByRole("button", { name: /^Workspace:/ });
  await expect(switcher).toHaveAccessibleName(/^Workspace: Personal/);
  const search = page.getByRole("main").getByRole("searchbox");
  await expect(search).toHaveValue(`personal-${stamp}`);

  // Work has no filter of its own yet
  await switcher.click();
  await page.getByRole("menuitem", { name: /^Work/ }).click();
  await expect(switcher).toHaveAccessibleName(/^Workspace: Work/);
  await expect(search).toHaveValue("");
  await search.fill(`work-${stamp}`);
  await expect(page).toHaveURL(new RegExp(`q=work-${stamp}`));

  // and each comes back with its own
  await page.keyboard.press("Escape");
  await switcher.click();
  await page.getByRole("menuitem", { name: /^Personal/ }).click();
  await expect(search).toHaveValue(`personal-${stamp}`);
  await switcher.click();
  await page.getByRole("menuitem", { name: /^Work/ }).click();
  await expect(search).toHaveValue(`work-${stamp}`);
});
