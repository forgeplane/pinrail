// The sidebar's card for a repository that has another name now, as when its
// checkout gets a remote: it offers to move the work items and reviews that
// are still under the old name. One repository at a time.

import { FolderGit2 } from "lucide-react";
import { useState } from "react";
import { api, errorMessage } from "../api/client";
import { listed, plural } from "../lib/format";
import { useLive } from "../state/live";
import { useToast } from "../state/toasts";
import { MergeRepoDialog } from "./MergeRepoDialog";

export function RenamedRepoNotice() {
  const { projectsListing } = useLive();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const renamed = projectsListing?.renamed?.[0];
  if (!renamed) return null;
  const { from, to, folder, items, reviews } = renamed;
  const left = [
    ...(items ? [plural(items, "work item", "work items")] : []),
    ...(reviews ? [plural(reviews, "review", "reviews")] : []),
  ];
  return (
    <div className="update-notice renamed-notice" role="region" aria-label="Renamed repository">
      <p>
        <FolderGit2 size={14} aria-hidden />
        <span>
          <b>{from}</b> is now <b>{to}</b>. Move its {listed(left)}?
        </span>
      </p>
      <div>
        <button
          type="button"
          className="chrome-button"
          onClick={() => api.keepRepo(from).catch((e) => toast(errorMessage(e), "danger"))}
        >
          Keep separate
        </button>
        <button type="button" className="chrome-button button-primary" onClick={() => setAsking(true)}>
          Move…
        </button>
      </div>
      {asking ? <MergeRepoDialog from={from} into={to} folder={folder} onClose={() => setAsking(false)} /> : null}
    </div>
  );
}
