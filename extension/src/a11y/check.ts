// Checks the accessibility of a page, or of one element and what is inside
// it, with axe-core.

import axe, { type NodeResult, type Result } from "axe-core";
import type { A11yAnswer, A11yProblem } from "./types";

/** The elements Pinrail adds to the page, which are not the page's own. */
const OURS = ["pinrail-picker", "pinrail-markers", "pinrail-spotlight", "pinrail-recording"];
/** The most characters of an element's HTML. */
const MAX_HTML = 300;

const IMPACTS = ["minor", "moderate", "serious", "critical"];

/** axe-core's path to an element as a selector, with shadow roots joined by ` >>> `. */
function selectorOf(target: NodeResult["target"]): string {
  return target.map((part) => (Array.isArray(part) ? part.join(" >>> ") : part)).join(" >>> ");
}

function problem(result: Result, limit: number): A11yProblem {
  return {
    rule: result.id,
    impact: result.impact ?? null,
    summary: result.help,
    wcag: result.tags.flatMap((tag) => {
      const criterion = /^wcag(\d)(\d)(\d+)$/.exec(tag);
      return criterion ? [criterion.slice(1).join(".")] : [];
    }),
    help_url: result.helpUrl,
    count: result.nodes.length,
    elements: result.nodes.slice(0, limit).map((node) => ({
      selector: selectorOf(node.target),
      html: node.html.length > MAX_HTML ? `${node.html.slice(0, MAX_HTML)}…` : node.html,
      fix: node.failureSummary ?? "",
    })),
  };
}

/** The problems with the worst first. */
function problems(results: Result[], limit: number): A11yProblem[] {
  const weight = (result: Result) => IMPACTS.indexOf(result.impact ?? "");
  return [...results].sort((a, b) => weight(b) - weight(a)).map((result) => problem(result, limit));
}

/** axe-core refuses to run twice at once, as two sessions may ask. */
let last: Promise<unknown> = Promise.resolve();

export async function check(selector: string | null, limit: number): Promise<A11yAnswer> {
  let root: Document | Element = document;
  let matches: number | undefined;
  if (selector !== null) {
    let scope: ParentNode = document;
    for (const part of selector.split(">>>").map((part) => part.trim())) {
      let found: NodeListOf<Element>;
      try {
        found = scope.querySelectorAll(part);
      } catch {
        return { ok: false, error: "invalid" };
      }
      if (!found.length) return { ok: false, error: "not_found" };
      matches = found.length;
      root = found[0];
      scope = root.shadowRoot ?? root;
    }
  }
  const run = last.then(() =>
    axe.run(
      { include: [root as Node], exclude: OURS },
      {
        // the frames have no axe-core of their own to answer with
        iframes: false,
        resultTypes: ["violations", "incomplete"],
        rules: { "frame-tested": { enabled: false }, "focus-order-semantics": { enabled: true } },
      },
    ),
  );
  last = run.catch(() => {});
  const results = await run;
  return {
    ok: true,
    ...(matches === undefined ? {} : { matches }),
    report: {
      problems: problems(results.violations, limit),
      to_check: problems(results.incomplete, limit),
      frames: root.querySelectorAll("iframe, frame").length + (root instanceof HTMLIFrameElement ? 1 : 0),
    },
  };
}
