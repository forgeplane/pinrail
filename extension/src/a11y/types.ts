// What the accessibility check in the page answers, and how the worker
// finds it there.

/** The symbol under which a11y.js installs the check in the extension's own world of the page. */
export const A11Y_KEY = "pinrail.a11y";

/** An element with a problem. */
export type A11yElement = {
  /** its CSS selector, with shadow roots joined by ` >>> ` */
  selector: string;
  html: string;
  /** what axe-core says is wrong with it, and how to fix it */
  fix: string;
};

/** A rule of axe-core that elements break, or that a person has to check on them. */
export type A11yProblem = {
  rule: string;
  /** minor, moderate, serious or critical */
  impact: string | null;
  summary: string;
  /** the WCAG success criteria of the rule, such as `1.4.3`; none for a best practice */
  wcag: string[];
  help_url: string;
  /** how many elements it concerns; `elements` has the first of them */
  count: number;
  elements: A11yElement[];
};

export type A11yReport = {
  problems: A11yProblem[];
  /** what axe-core could not decide, such as the contrast of text over an image */
  to_check: A11yProblem[];
  /** how many frames are inside the part checked: their content is not checked */
  frames: number;
};

export type A11yAnswer =
  { ok: true; matches?: number; report: A11yReport } | { ok: false; error: "invalid" | "not_found" };

export type A11yCheck = (selector: string | null, limit: number) => Promise<A11yAnswer>;
