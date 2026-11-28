// The Pinrail pane in DevTools' Elements panel: it names the element the
// Elements panel selected, and adds it to the picks, as a click with the
// picker would. The picks are sent from the side panel or the Pinrail
// panel with the next message.

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { send } from "../shared/messages";
import { useBatch } from "../panel/batch";
import "../shared/page.css";
import "../panel/panel.css";

/** Runs `expression` in the inspected page, where `$0` is the selected element. */
function inPage<T>(expression: string): Promise<T> {
  return new Promise((resolve, reject) =>
    chrome.devtools.inspectedWindow.eval(expression, (result, error) =>
      error ? reject(new Error(error.value ?? error.description)) : resolve(result as T),
    ),
  );
}

const NAME = `$0 ? $0.localName + ($0.id ? "#" + $0.id : $0.classList.length ? "." + $0.classList[0] : "") : ""`;

function Pane() {
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const batch = useBatch();

  useEffect(() => {
    const read = () => void inPage<string>(NAME).then(setSelected, () => setSelected(""));
    read();
    chrome.devtools.panels.elements.onSelectionChanged.addListener(read);
    return () => chrome.devtools.panels.elements.onSelectionChanged.removeListener(read);
  }, []);

  const add = async () => {
    setError(null);
    try {
      await inPage(`$0 && $0.setAttribute("data-pinrail-inspected", "")`);
      const picked = await send({ type: "pick-inspected", tabId: chrome.devtools.inspectedWindow.tabId });
      if (!picked.ok) setError(picked.error);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="panel-empty">
      <p>
        Selected: <code>{selected || "nothing"}</code>
      </p>
      <button type="button" className="button button-primary" disabled={!selected} onClick={() => void add()}>
        Add to picks
      </button>
      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      <p className="muted">
        {batch.length
          ? `${batch.length} ${batch.length === 1 ? "pick goes" : "picks go"} with your next message from Pinrail.`
          : "Picks go with your next message from the Pinrail panel or the side panel."}
      </p>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Pane />
  </StrictMode>,
);
