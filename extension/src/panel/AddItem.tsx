// Adding a work item to a session's repository from the side panel, as
// the person would in the app.

import { api, errorMessage } from "@pinrail/client";
import { useState } from "react";

export function AddItem({ repo, onDone }: { repo: string; onDone: (added: string | null) => void }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = () => {
    setAdding(true);
    api.addItem({ repo, title: title.trim(), body: body.trim() || undefined }).then(
      (item) => onDone(item.key),
      (e: unknown) => {
        setAdding(false);
        setError(errorMessage(e, "The work item could not be added."));
      },
    );
  };

  return (
    <form
      className="panel-form inline"
      aria-label="Add work item"
      onSubmit={(event) => {
        event.preventDefault();
        add();
      }}
    >
      <h2>Work item in {repo}</h2>
      <label>
        Title
        <input autoFocus placeholder="Title" value={title} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <label>
        Description
        <textarea
          rows={2}
          aria-label="Description"
          placeholder="Optional"
          value={body}
          onChange={(event) => setBody(event.target.value)}
        />
      </label>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="button" className="button button-quiet" onClick={() => onDone(null)}>
          Cancel
        </button>
        <button type="submit" className="button button-primary" disabled={!title.trim() || adding}>
          Add
        </button>
      </div>
    </form>
  );
}
