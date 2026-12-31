// The dialog that moves everything in one repository to another: from the
// sidebar's card, for a repository that has another name now, or from the
// repository's menu in Settings, where the person picks the other one.

import { useId, useState } from "react";
import { api, errorMessage } from "../api/client";
import type { RepoMerge } from "../api/types";
import { plural } from "../lib/format";
import { useLoad } from "../lib/useLoad";
import { useToast } from "../state/toasts";
import { Dialog } from "./Dialog";
import { Select } from "./Select";
import { short } from "./welcome/names";

/** What happens to the keys of the items that move. */
function keysNote({ prefix, new_prefix }: RepoMerge) {
  if (new_prefix) return `They take the next ${new_prefix} keys. The old ${prefix} keys still find them`;
  return `Their keys stay the same, such as ${prefix}-1`;
}

export function MergeRepoDialog({
  from,
  into: given,
  folder,
  choices = [],
  onClose,
}: {
  from: string;
  /** its new name; without one, the person picks among the `choices` */
  into?: string;
  /** the folder whose repository has the new name */
  folder?: string;
  choices?: string[];
  onClose: () => void;
}) {
  const toast = useToast();
  const titleId = useId();
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const into = given ?? picked;
  const { data, error } = useLoad(
    async () => (into ? { into, moves: await api.mergePreview(from, into) } : null),
    [from, into],
  );
  // what was read for the repository picked before says nothing of this one
  const moves = data?.into === into ? data.moves : null;
  const merge = async () => {
    setBusy(true);
    try {
      await api.mergeRepo(from, into);
      toast(`Moved ${from} to ${into}`);
      onClose();
    } catch (e) {
      toast(errorMessage(e), "danger");
      setBusy(false);
    }
  };
  return (
    <Dialog labelledBy={titleId} className="project-dialog merge-dialog" onClose={onClose}>
      <div className="dialog-head">
        <h2 id={titleId}>{given ? `Move ${from} to ${given}?` : `Merge ${from} into another repository`}</h2>
      </div>
      {given ? (
        <p className="dim">
          The repository in <span className="mono">{short(folder ?? "")}</span> is now called {given}. Its sessions have
          moved. This is still under the old name:
        </p>
      ) : (
        <Select
          label="Repository to merge into"
          value={picked}
          options={[
            { value: "", label: "Choose a repository…" },
            ...choices.map((repo) => ({ value: repo, label: repo })),
          ]}
          onChange={setPicked}
          searchable
        />
      )}
      {moves ? (
        <>
          <ul className="merge-list">
            {moves.items ? (
              <li>
                <b>{plural(moves.items, "work item", "work items")}</b>
                <span>{keysNote(moves)}</span>
              </li>
            ) : null}
            {moves.reviews ? (
              <li>
                <b>{plural(moves.reviews, "review", "reviews")}</b>
                <span>With their questions and decisions</span>
              </li>
            ) : null}
            {moves.sessions ? (
              <li>
                <b>{plural(moves.sessions, "session", "sessions")}</b>
                <span>With their threads</span>
              </li>
            ) : null}
            {moves.items + moves.reviews + moves.sessions === 0 ? <li className="dim">Nothing to move</li> : null}
          </ul>
          <p className="dim">
            {from} is then removed from the list of repositories, and agents that still use its name work in {into}.
            This cannot be undone.
          </p>
        </>
      ) : null}
      {error ? <p className="notice notice-danger">{errorMessage(error)}</p> : null}
      <div className="dialog-actions">
        <button type="button" className="chrome-button" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="chrome-button button-primary" disabled={!moves || busy} onClick={merge}>
          Move
        </button>
      </div>
    </Dialog>
  );
}
