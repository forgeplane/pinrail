// The workspace tabs in Settings › Projects, laid out by the browser.

import { afterEach, expect, test } from "vitest";
import { cleanup, render } from "../../testing/render";
import type { Workspace } from "../../api/types";
import { WorkspaceTabs } from "./Workspaces";
import "../../theme.css";

afterEach(() => cleanup());

const none = () => {};
const tabs = (names: string[]) => (
  <div style={{ width: 600 }}>
    <WorkspaceTabs
      workspaces={names.map((name) => ({ id: name, name, projects: 5 }) as unknown as Workspace)}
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
