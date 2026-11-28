// Starting an agent from the side panel: the agent, the folder it works in,
// from those agents worked in lately or typed, and its first task. The new
// session opens once it starts.

import { errorMessage, runtime, type RecentFolder, type StartableAgent } from "@pinrail/client";
import { useEffect, useState } from "react";
import type { SessionRef } from "../shared/originMemory";

export function NewSession({ onStarted, onCancel }: { onStarted: (s: SessionRef) => void; onCancel: () => void }) {
  const [agents, setAgents] = useState<StartableAgent[]>([]);
  const [folders, setFolders] = useState<RecentFolder[]>([]);
  const [agent, setAgent] = useState("");
  const [folder, setFolder] = useState("");
  const [task, setTask] = useState("");
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void runtime.startable().then((list) => {
      const installed = list.filter((a) => a.installed);
      setAgents(installed);
      setAgent((installed.find((a) => a.preferred) ?? installed[0])?.id ?? "");
    });
    void runtime.recentFolders().then((list) => {
      const existing = list.filter((f) => f.exists);
      setFolders(existing);
      setFolder((f) => f || existing[0]?.folder || "");
    });
  }, []);

  const start = () => {
    setStarting(true);
    setError(null);
    runtime
      .start({
        agent,
        folder: folder.trim(),
        task: task.trim() || undefined,
        cols: 100,
        rows: 30,
        local_id: crypto.randomUUID(),
      })
      .then(
        ({ session }) => onStarted({ agent: session.agent, id: session.id }),
        (e: unknown) => {
          setStarting(false);
          setError(errorMessage(e, "The agent could not be started."));
        },
      );
  };

  return (
    <form
      className="panel-form"
      aria-label="New session"
      onSubmit={(event) => {
        event.preventDefault();
        start();
      }}
    >
      <h2>New session</h2>
      <label>
        Agent
        <select value={agent} onChange={(event) => setAgent(event.target.value)}>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        Folder
        <input list="recent-folders" value={folder} onChange={(event) => setFolder(event.target.value)} />
        <datalist id="recent-folders">
          {folders.map((f) => (
            <option key={f.folder} value={f.folder}>
              {f.repo ?? ""}
            </option>
          ))}
        </datalist>
      </label>
      <label>
        Task
        <textarea
          rows={3}
          placeholder="What the agent should do first"
          value={task}
          onChange={(event) => setTask(event.target.value)}
        />
      </label>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="form-actions">
        <button type="button" className="button button-quiet" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="button button-primary" disabled={!agent || !folder.trim() || starting}>
          {starting ? "Starting…" : "Start"}
        </button>
      </div>
    </form>
  );
}
