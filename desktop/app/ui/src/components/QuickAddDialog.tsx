// Adding a work item from any page: the Work items page's quick add, in a
// dialog that ⌘⇧C opens. The item is added where the person is, and a
// toast names it. The repository is the one the page shows, such as a
// session's or a review's, else the one the page is narrowed to, else the
// last one used here, else the first.

import { useState } from "react";
import { useSearchParams } from "react-router";
import { api } from "../api/client";
import type { WorkItem } from "../api/types";
import { pageRepo } from "../lib/pageRepo";
import { useLoad } from "../lib/useLoad";
import { useWorkspace } from "../state/workspace";
import { useToast } from "../state/toasts";
import { QuickAddBox } from "./QuickAddBox";

const LAST_REPO = "pinrail.quickAdd.repo";

export function QuickAddDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [params] = useSearchParams();
  // as the dialog opens: the page under it does not change while it shows
  const [shown] = useState(pageRepo);
  // the repositories and items of the selected workspace
  const { scope, shows } = useWorkspace();
  const { data: loaded, error } = useLoad(
    () =>
      Promise.all([api.projects(), api.items(scope)]).then(([projects, listed]) => ({
        items: listed.items,
        repos: [
          ...new Set([
            ...projects.projects.flatMap((p) => p.repos.map((r) => r.repo)),
            ...projects.loose.map((r) => r.repo),
            ...listed.items.map((i) => i.repo),
            ...(shown ? [shown] : []),
          ]),
        ].filter((repo) => repo === shown || shows(repo)),
      })),
    [shown, scope, shows],
  );
  const repos = loaded?.repos ?? null;
  const items: WorkItem[] = loaded?.items ?? [];

  const last = (() => {
    try {
      return localStorage.getItem(LAST_REPO);
    } catch {
      return null;
    }
  })();
  // the page's repository: a list's `repo`, or the inbox's filter when it
  // names one repository alone
  const scopes = (params.get("scope") ?? "").split(",").filter(Boolean);
  const here = params.get("repo") ?? (scopes.length === 1 && scopes[0].includes("/") ? scopes[0] : null);
  const defaultRepo = [shown, here, last].find((r) => r && repos?.includes(r)) ?? null;

  return (
    <div className="app-dialog-backdrop quick-add-backdrop" onMouseDown={onClose}>
      <div
        className="app-dialog quick-add-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Add a work item"
        onMouseDown={(e) => e.stopPropagation()}
      >
        {error ? <p className="notice notice-danger">{error}</p> : null}
        {repos ? (
          <QuickAddBox
            onClose={onClose}
            repos={repos}
            items={items}
            defaultRepo={defaultRepo}
            defaultParent={null}
            enterHint="Add"
            onAdded={(item, more, started) => {
              try {
                localStorage.setItem(LAST_REPO, item.repo);
              } catch {
                // no storage
              }
              // a start names the item in its own toast
              if (!started) toast(`${item.key} added`);
              if (!more) onClose();
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
