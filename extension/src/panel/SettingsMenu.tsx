// The side panel's settings button and dropdown menu: quick toggles for
// extension preferences (such as attaching screenshots with picks, Follow
// agent and the production site warnings) plus a link to full extension
// options.

import { ExternalLink, Settings } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { PICK_SCREENSHOT, PRODUCTION_WARNING, savePickScreenshot, saveProductionWarning } from "../shared/preferences";
import { FOLLOW_AGENT, saveFollowAgent } from "../shared/spotlight";
import { useLocalStored } from "../shared/stored";

type ToggleItem = {
  id: string;
  label: string;
  detail: string;
  checked: boolean;
  set: (on: boolean) => void;
};

export function SettingsMenu() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pickScreenshot = useLocalStored<boolean>(PICK_SCREENSHOT, true);
  const followAgent = useLocalStored<boolean>(FOLLOW_AGENT, true);
  const productionWarning = useLocalStored<boolean>(PRODUCTION_WARNING, true);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrap.current && !wrap.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const items: ToggleItem[] = [
    {
      id: "pick-screenshot",
      label: "Attach screenshot with picks",
      detail: "Capture an annotated screenshot when sending picked elements.",
      checked: pickScreenshot,
      set: (on) => void savePickScreenshot(on),
    },
    {
      id: "follow-agent",
      label: "Follow agent",
      detail: "Outline elements in the page as the agent reads or acts on them.",
      checked: followAgent,
      set: (on) => void saveFollowAgent(on),
    },
    {
      id: "production-warning",
      label: "Warn about production sites",
      detail: "Show a warning when an agent can act on a site that looks like production.",
      checked: productionWarning,
      set: (on) => void saveProductionWarning(on),
    },
  ];

  return (
    <div className="settings-menu-wrap" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        className={`icon-button settings-toggle ${open ? "is-open" : ""}`}
        aria-label="Settings"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Settings"
        onClick={() => setOpen((was) => !was)}
      >
        <Settings size={15} aria-hidden />
      </button>
      {open ? (
        <div className="settings-menu" role="menu" aria-label="Settings">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitemcheckbox"
              aria-checked={item.checked}
              className="settings-item"
              onClick={() => item.set(!item.checked)}
            >
              <span className="settings-item-text">
                <span className="settings-item-label">{item.label}</span>
                <span className="settings-item-detail">{item.detail}</span>
              </span>
              <span className={`settings-switch ${item.checked ? "is-on" : ""}`} aria-hidden />
            </button>
          ))}
          <div className="settings-divider" role="separator" />
          <a
            href="options.html"
            target="_blank"
            rel="noreferrer"
            role="menuitem"
            className="settings-link"
            onClick={() => setOpen(false)}
          >
            <span>More options</span>
            <ExternalLink size={12} aria-hidden />
          </a>
        </div>
      ) : null}
    </div>
  );
}
