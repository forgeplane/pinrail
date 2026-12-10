// The Record button in the panel's header: it records what the person does
// in the tab beside the panel, as the recorder of a shared tab does, until
// it is pressed again. The recording then goes into the message box as a
// pill, and is sent with the message.

import { Circle, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { RECORDED, RECORDING_NOW, sendRecord, type Draft, type RecordingNow } from "../shared/recording";
import { sitePattern } from "./allowSharing";
import { useActiveTab } from "./useTab";

/** A value of the extension's session storage, as it changes. */
function useSession<T>(key: string, empty: T): T {
  const [value, setValue] = useState<T>(empty);
  useEffect(() => {
    const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (key in changes) setValue((changes[key].newValue as T | undefined) ?? empty);
    };
    chrome.storage.session.onChanged.addListener(changed);
    void chrome.storage.session.get(key).then((stored) => setValue((stored[key] as T | undefined) ?? empty));
    return () => chrome.storage.session.onChanged.removeListener(changed);
    // `empty` is a constant of each caller
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return value;
}

const NO_DRAFTS: Draft[] = [];

/** The recordings made with the Record button and not sent yet. */
export const useDrafts = () => useSession<Draft[]>(RECORDED, NO_DRAFTS);

/** Removes recordings that were not sent, with their steps. */
export const dropDrafts = (ids: string[]) => sendRecord({ type: "drop-drafts", ids });

/** Recording the tab beside the panel, and why it could not start. */
export function useRecording() {
  const tab = useActiveTab();
  const now = useSession<RecordingNow | null>(RECORDING_NOW, null);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    if (!tab?.origin) return setError("Pinrail records web pages only.");
    // asked first, while the click still counts
    const allowed = await chrome.permissions.request({ origins: [sitePattern(tab.origin)] }).catch(() => false);
    if (!allowed) return setError(`Pinrail needs access to ${tab.origin.replace(/^https?:\/\//, "")} to record it.`);
    const found = await chrome.tabs.get(tab.id);
    const answer = await sendRecord({
      type: "start-button-recording",
      tab: { tabId: tab.id, origin: tab.origin, url: found.url ?? tab.url, title: found.title ?? "" },
    });
    setError(answer.ok ? null : answer.error);
  };

  const stop = async () => {
    const draft = await sendRecord({ type: "stop-button-recording" });
    setError(draft ? null : "Nothing was recorded: Pinrail records clicks, typing, keys and page changes.");
  };

  return {
    recording: now !== null,
    toggle: () => void (now ? stop() : start()),
    error,
    dismiss: () => setError(null),
  };
}

export function RecordButton({ recording, onClick }: { recording: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`button record-button ${recording ? "is-recording" : ""}`}
      aria-pressed={recording}
      onClick={onClick}
      title={
        recording
          ? "Stop recording, and add the recording to the message"
          : "Record your clicks, typing and page changes in this tab, with a screenshot of each step"
      }
    >
      {recording ? <Square size={11} fill="currentColor" /> : <Circle size={12} />}
      {recording ? "Stop" : "Record"}
    </button>
  );
}
