// The side panel's theme toggle: it moves from the system's appearance to
// light, to dark, and back, for every page of the extension.

import { Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useState } from "react";
import { followTheme, nextTheme, saveThemeChoice, type ThemeChoice } from "../shared/theme";

const SHOWN: Record<ThemeChoice, { icon: typeof Sun; label: string }> = {
  system: { icon: Monitor, label: "Theme: same as the system" },
  light: { icon: Sun, label: "Theme: light" },
  dark: { icon: Moon, label: "Theme: dark" },
};

export function ThemeToggle() {
  const [choice, setChoice] = useState<ThemeChoice>("system");
  useEffect(() => followTheme(setChoice), []);
  const { icon: Icon, label } = SHOWN[choice];
  return (
    <button
      type="button"
      className="icon-button theme-toggle"
      aria-label={label}
      title={`${label}. Click to change it.`}
      onClick={() => void saveThemeChoice(nextTheme(choice))}
    >
      <Icon size={15} aria-hidden />
    </button>
  );
}
