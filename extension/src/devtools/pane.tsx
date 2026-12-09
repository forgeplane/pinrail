// The Pinrail pane in DevTools' Elements panel: it shows the element the
// Elements panel selected, and adds it to the picks, as a click with the
// picker would. The picks are sent from the side panel with the next
// message.

import { Check, Crosshair } from "lucide-react";
import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { send } from "../shared/messages";
import { useBatch } from "../panel/batch";
import "../shared/page.css";
import "./pane.css";

/** What the pane shows of the selected element. */
type Selected = {
  tag: string;
  id: string;
  classes: string[];
  width: number;
  height: number;
  text: string;
  /** the nearest React component around it, when the page uses React */
  component: string;
};

/** Runs `expression` in the inspected page, where `$0` is the selected element. */
function inPage<T>(expression: string): Promise<T> {
  return new Promise((resolve, reject) =>
    chrome.devtools.inspectedWindow.eval(expression, (result, error) =>
      error ? reject(new Error(error.value ?? error.description)) : resolve(result as T),
    ),
  );
}

const DESCRIBE = `(() => {
  const e = $0;
  if (!(e instanceof Element)) return null;
  const box = e.getBoundingClientRect();
  let component = "";
  const key = Object.keys(e).find((k) => k.startsWith("__reactFiber$"));
  for (let f = key ? e[key] : null; f && !component; f = f.return)
    if (typeof f.type === "function") component = f.type.displayName || f.type.name || "";
  return {
    tag: e.localName,
    id: e.id,
    classes: [...e.classList].slice(0, 3),
    width: Math.round(box.width),
    height: Math.round(box.height),
    text: (e.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 80),
    component,
  };
})()`;

function Pane() {
  const [selected, setSelected] = useState<Selected | null>(null);
  const [added, setAdded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const batch = useBatch();

  useEffect(() => {
    const read = () => {
      setAdded(false);
      setError(null);
      void inPage<Selected | null>(DESCRIBE).then(setSelected, () => setSelected(null));
    };
    read();
    chrome.devtools.panels.elements.onSelectionChanged.addListener(read);
    return () => chrome.devtools.panels.elements.onSelectionChanged.removeListener(read);
  }, []);

  const add = async () => {
    setError(null);
    try {
      await inPage(`$0 && $0.setAttribute("data-pinrail-inspected", "")`);
      const picked = await send({ type: "pick-inspected", tabId: chrome.devtools.inspectedWindow.tabId });
      if (picked.ok) setAdded(true);
      else setError(picked.error);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const waiting = batch.length === 1 ? "1 pick goes" : `${batch.length} picks go`;
  return (
    <main className="pane">
      {selected ? (
        <section className="pane-element" aria-label="Selected element">
          <code className="pane-name">
            <span className="pane-tag">{selected.tag}</span>
            {selected.id ? <span className="pane-id">#{selected.id}</span> : null}
            {selected.classes.map((c) => (
              <span key={c} className="pane-class">
                .{c}
              </span>
            ))}
          </code>
          <div className="pane-meta">
            <span>
              {selected.width} × {selected.height}
            </span>
            {selected.component ? (
              <span>
                in <code>{`<${selected.component}>`}</code>
              </span>
            ) : null}
          </div>
          {selected.text ? <p className="pane-text">{selected.text}</p> : null}
        </section>
      ) : (
        <p className="pane-empty">Select an element in the Elements panel to add it to your picks.</p>
      )}
      <button type="button" className="button button-primary" disabled={!selected || added} onClick={() => void add()}>
        {added ? <Check size={13} aria-hidden /> : <Crosshair size={13} aria-hidden />}
        {added ? "Added to picks" : "Add to picks"}
      </button>
      {error ? (
        <p className="error pane-note" role="alert">
          {error}
        </p>
      ) : (
        <p className="pane-note">
          {batch.length
            ? `${waiting} with your next message from the side panel.`
            : "Picks go with your next message from the side panel."}
        </p>
      )}
    </main>
  );
}

// the pane sits in DevTools, so it takes DevTools' own theme
document.documentElement.dataset.theme = chrome.devtools.panels.themeName === "dark" ? "dark" : "light";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Pane />
  </StrictMode>,
);
