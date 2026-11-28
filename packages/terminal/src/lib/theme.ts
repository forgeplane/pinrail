// The page's colour scheme, which the terminals draw in: the shell sets it
// on the root element as `data-theme`.

export type Theme = "light" | "dark";

/** The scheme the page shows now. */
export function currentTheme(): Theme {
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}
