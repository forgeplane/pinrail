// The workspace tabs in Settings › Projects, laid out by the browser.

import { afterEach, expect, test } from "vitest";
import { cleanup, render } from "../../testing/render";
import type { Workspace } from "../../api/types";
import { WorkspaceTabs } from "./Workspaces";
import "../../theme.css";

afterEach(() => cleanup());

const none = () => {};
const tabs = (names: string[], counts = names.map(() => ({ projects: 5, repos: 12 }))) => (
  <div style={{ width: 600 }}>
    <WorkspaceTabs
      workspaces={names.map((name, i) => ({ id: name, name, ...counts[i] }) as unknown as Workspace)}
      current={names[0]}
      onSelect={none}
      onNew={none}
      onMoveRepo={none}
      onMoveProject={none}
      onOrder={none}
    />
  </div>
);

test("the tabs that fit show no scrollbar", async () => {
  await render(tabs(["Personal", "Work"]));
  const list = document.querySelector<HTMLElement>(".workspace-tablist")!;
  // a scrollbar takes its room from the content
  expect([list.offsetWidth - list.clientWidth, list.offsetHeight - list.clientHeight]).toEqual([0, 0]);
  expect([list.scrollWidth - list.clientWidth, list.scrollHeight - list.clientHeight]).toEqual([0, 0]);
  // the open tab's line covers the line under the tabs
  const bar = document.querySelector(".workspace-tabs")!.getBoundingClientRect();
  expect(document.querySelector(".workspace-tab")!.getBoundingClientRect().bottom).toBe(bar.bottom);
});

test("a tab says how many projects and repositories its workspace has", async () => {
  await render(
    tabs(
      ["Personal", "Work"],
      [
        { projects: 5, repos: 12 },
        { projects: 0, repos: 1 },
      ],
    ),
  );
  const said = [...document.querySelectorAll(".workspace-tab-count")].map((count) => count.textContent);
  expect(said).toEqual(["5 projects · 12 repos", "1 repo"]);
});
