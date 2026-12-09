// Light or dark: the extension's pages follow the system's appearance, or
// the person's choice from the toggle in the side panel. A page applies it
// as `data-theme` on its root element, which page.css and the terminals
// read.

/** The person's choice: the system's appearance, or one of the two. */
export type ThemeChoice = "system" | "light" | "dark";

const CHOICE = "theme";
/** the last theme applied, read before the stored choice arrives, so a page opens in it */
const LAST = "pinrail-theme";

const system = () => matchMedia("(prefers-color-scheme: dark)");

/** The scheme a page shows for the person's choice. */
export function resolveTheme(choice: ThemeChoice, systemDark: boolean): "light" | "dark" {
  if (choice === "system") return systemDark ? "dark" : "light";
  return choice;
}

/** The choice the toggle moves to next: system, then light, then dark. */
export function nextTheme(choice: ThemeChoice): ThemeChoice {
  return choice === "system" ? "light" : choice === "light" ? "dark" : "system";
}

function apply(scheme: "light" | "dark") {
  if (document.documentElement.dataset.theme === scheme) return;
  document.documentElement.dataset.theme = scheme;
  localStorage.setItem(LAST, scheme);
  window.dispatchEvent(new Event("pinrail:appearance"));
}

/** Applies the theme to this page, and follows the choice and the system's
 *  appearance as they change. `onChoice` hears the choice, for the toggle. */
export function followTheme(onChoice?: (choice: ThemeChoice) => void): () => void {
  const last = localStorage.getItem(LAST);
  if (last === "light" || last === "dark") document.documentElement.dataset.theme = last;
  else apply(system().matches ? "dark" : "light");

  let choice: ThemeChoice = "system";
  const update = () => {
    apply(resolveTheme(choice, system().matches));
    onChoice?.(choice);
  };
  void chrome.storage.local.get(CHOICE).then((stored) => {
    choice = (stored[CHOICE] as ThemeChoice | undefined) ?? "system";
    update();
  });
  const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
    if (!changes[CHOICE]) return;
    choice = (changes[CHOICE].newValue as ThemeChoice | undefined) ?? "system";
    update();
  };
  chrome.storage.local.onChanged.addListener(changed);
  system().addEventListener("change", update);
  return () => {
    chrome.storage.local.onChanged.removeListener(changed);
    system().removeEventListener("change", update);
  };
}

export function saveThemeChoice(choice: ThemeChoice): Promise<void> {
  return chrome.storage.local.set({ [CHOICE]: choice });
}
