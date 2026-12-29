// The CSS rules that match an element, read from the page's style sheets
// in a browser without a debugger for extensions. The answer has the shape
// of the debugger's, which shared/styles.ts reads. A sheet's rules have no
// line there, so a rule names its file alone.

import {
  buildStyles,
  extractStyles,
  sheetOwnerFromNode,
  type CssProperty,
  type CssStyle,
  type MatchedStyles,
  type RuleMatch,
  type SheetHeader,
  type SheetOwner,
} from "../shared/styles";
import type { Params } from "./debuggee";
import { CommandError, type CommandResult } from "./link";

type Sheet = { styleSheetId: string; sourceURL?: string; owner?: { localName: string; attributes: string[] } };
type Collected = {
  matches: number;
  computed: { name: string; value: string }[];
  matched: MatchedStyles;
  sheets: Sheet[];
  /** the addresses of the sheets of other sites, whose rules the page may not read */
  closed: string[];
};
type Answer = ({ ok: true } & Collected) | { ok: false; error: "invalid" | "not_found" };

/** The most characters of one style sheet of another site that are read. */
const MAX_SHEET = 4 * 1024 * 1024;

/**
 * Runs in the page: the rules that match the element and its ancestors, in
 * the order in which they win, the later over the earlier. `texts` holds the
 * sheets of other sites, by address, once the extension has read them.
 */
export function collectStyles(parts: string[], texts: Record<string, string>): Answer {
  let root: ParentNode = document;
  let element: Element | null = null;
  let matches = 0;
  try {
    for (const part of parts) {
      matches = root.querySelectorAll(part).length;
      element = root.querySelector(part);
      if (!element) return { ok: false, error: "not_found" };
      root = element.shadowRoot ?? element;
    }
  } catch {
    return { ok: false, error: "invalid" };
  }
  if (!element) return { ok: false, error: "not_found" };

  /** Splits CSS at a separator outside brackets and strings. */
  const split = (css: string, separator: string): string[] => {
    const found: string[] = [];
    let from = 0;
    let depth = 0;
    let quote = "";
    for (let i = 0; i < css.length; i++) {
      const c = css[i];
      if (c === "\\") i++;
      else if (quote) {
        if (c === quote) quote = "";
      } else if (c === '"' || c === "'") quote = c;
      else if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) depth--;
      else if (c === separator && depth === 0) {
        found.push(css.slice(from, i));
        from = i + 1;
      }
    }
    found.push(css.slice(from));
    return found.map((part) => part.trim()).filter(Boolean);
  };

  /** How specific a selector without commas is: its ids, its classes and its tags. */
  const specificity = (selector: string): number[] => {
    const total = [0, 0, 0];
    const add = (other: number[]) => other.forEach((n, i) => (total[i] += n));
    const highest = (list: string) =>
      split(list, ",")
        .map(specificity)
        .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
        .at(-1) ?? [0, 0, 0];
    let i = 0;
    /** The text in the brackets that open at `i`, which it moves past. */
    const inside = () => {
      const from = i + 1;
      let depth = 0;
      for (; i < selector.length; i++) {
        if (selector[i] === "\\") i++;
        else if (selector[i] === "(") depth++;
        else if (selector[i] === ")" && --depth === 0) return selector.slice(from, i++);
      }
      return selector.slice(from);
    };
    const NAME = /(?:\\.|[\w-]|[^\0-\x7f])+/y;
    const name = () => {
      NAME.lastIndex = i;
      const found = NAME.exec(selector)?.[0] ?? "";
      i += found.length;
      return found;
    };
    while (i < selector.length) {
      const c = selector[i];
      if (c === "#" || c === ".") {
        i++;
        name();
        total[c === "#" ? 0 : 1]++;
      } else if (c === "[") {
        i = selector.indexOf("]", i) + 1 || selector.length;
        total[1]++;
      } else if (c === ":") {
        const pseudoElement = selector[i + 1] === ":";
        i += pseudoElement ? 2 : 1;
        const pseudo = name().toLowerCase();
        const list = selector[i] === "(" ? inside() : null;
        if (pseudoElement) total[2]++;
        else if (pseudo === "where") continue;
        else if (list !== null && ["is", "not", "has", "matches", "-moz-any"].includes(pseudo)) add(highest(list));
        else {
          total[1]++;
          const of = list && /^nth-(last-)?child$/.test(pseudo) ? /\sof\s(.*)$/s.exec(list) : null;
          if (of) add(highest(of[1]));
        }
      } else if (name()) total[2]++;
      else i++;
    }
    return total;
  };

  const properties = (style: CSSStyleDeclaration): CssStyle => ({
    cssProperties: split(style.cssText, ";").flatMap((text): CssProperty[] => {
      const colon = text.indexOf(":");
      if (colon < 1) return [];
      const value = text.slice(colon + 1).trim();
      const important = /\s*!important$/i.test(value);
      return [
        {
          name: text.slice(0, colon).trim(),
          value: value.replace(/\s*!important$/i, ""),
          text,
          ...(important && { important }),
        },
      ];
    }),
  });

  type Rule = { selector: string; shown: string; style: CSSStyleDeclaration; sheet: string; layer: number };
  const sheets: Sheet[] = [];
  const closed = new Set<string>();
  const roots = new Map<Node, Rule[]>();

  /** Every style rule of a document or shadow root that applies now, in the order of its sheets. */
  const rulesOf = (owner: Document | ShadowRoot): Rule[] => {
    const known = roots.get(owner);
    if (known) return known;
    const rules: Rule[] = [];
    // the layers in the order they are named first; what is in none wins over them
    const layers: string[] = [];
    const layerOf = (name: string) => {
      const steps = name.split(".");
      steps.forEach((_, i) => {
        const outer = steps.slice(0, i + 1).join(".");
        if (!layers.includes(outer)) layers.push(outer);
      });
      return name;
    };
    const named: string[] = [];
    let anonymous = 0;
    const walk = (list: CSSRuleList, sheet: string, layer: string, parent: string, around: string) => {
      const within = (name: string | null) => {
        const own = name || `(anonymous ${++anonymous})`;
        return layerOf(layer ? `${layer}.${own}` : own);
      };
      const style = (selector: string, shown: string, declarations: CSSStyleDeclaration) => {
        rules.push({
          selector,
          shown: around ? `${around} { ${shown} }` : shown,
          style: declarations,
          sheet,
          layer: 0,
        });
        named.push(layer);
      };
      for (const rule of list) {
        const kind = rule.constructor.name;
        const inner = (rule as CSSGroupingRule).cssRules as CSSRuleList | undefined;
        if (kind === "CSSStyleRule") {
          const { selectorText, style: declarations } = rule as CSSStyleRule;
          // a nested rule's `&` stands for the selector around it, which it starts with when it names none
          const nested = split(selectorText, ",").map((s) => (s.includes("&") ? s : `& ${s}`));
          const selector = parent ? nested.map((s) => s.replaceAll("&", `:is(${parent})`)).join(", ") : selectorText;
          if (declarations.length) style(selector, selectorText, declarations);
          if (inner?.length) walk(inner, sheet, layer, selector, around);
        } else if (kind === "CSSNestedDeclarations") {
          style(parent, "&", (rule as unknown as CSSStyleRule).style);
        } else if (kind === "CSSMediaRule") {
          if (matchMedia((rule as CSSMediaRule).media.mediaText).matches) walk(inner!, sheet, layer, parent, around);
        } else if (kind === "CSSSupportsRule") {
          if (CSS.supports((rule as CSSSupportsRule).conditionText)) walk(inner!, sheet, layer, parent, around);
        } else if (kind === "CSSLayerStatementRule") {
          for (const name of (rule as CSSLayerStatementRule).nameList) within(name);
        } else if (kind === "CSSLayerBlockRule") {
          walk(inner!, sheet, within((rule as CSSLayerBlockRule).name), parent, around);
        } else if (kind === "CSSImportRule") {
          const { styleSheet, media, layerName } = rule as CSSImportRule;
          if (styleSheet && matchMedia(media.mediaText || "all").matches)
            read(styleSheet, layerName == null ? layer : within(layerName));
        } else if (inner && (kind === "CSSContainerRule" || kind === "CSSScopeRule")) {
          // whether these apply cannot be read, so the rule says what it is in
          walk(inner, sheet, layer, parent, [around, rule.cssText.split("{")[0].trim()].filter(Boolean).join(" "));
        }
      }
    };
    const read = (sheet: CSSStyleSheet, layer = "") => {
      if (sheet.disabled || !matchMedia(sheet.media.mediaText || "all").matches) return;
      const node = sheet.ownerNode as Element | null;
      const id = `s${sheets.length}`;
      sheets.push({
        styleSheetId: id,
        ...(sheet.href ? { sourceURL: sheet.href } : {}),
        ...(node
          ? { owner: { localName: node.localName, attributes: [...node.attributes].flatMap((a) => [a.name, a.value]) } }
          : {}),
      });
      let list: CSSRuleList;
      try {
        list = sheet.cssRules;
      } catch {
        // a sheet of another site
        const text = sheet.href ? texts[sheet.href] : undefined;
        if (text === undefined) {
          if (sheet.href) closed.add(sheet.href);
          return;
        }
        const copy = new CSSStyleSheet();
        copy.replaceSync(text);
        list = copy.cssRules;
      }
      walk(list, id, layer, "", "");
    };
    for (const sheet of owner.styleSheets) read(sheet);
    for (const sheet of owner.adoptedStyleSheets ?? []) read(sheet);
    // a layer's own rules win over those of the layers in it
    const rank = (name: string): number[] =>
      name
        .split(".")
        .map((_, i, steps) => layers.indexOf(steps.slice(0, i + 1).join(".")))
        .concat(Infinity);
    const order = [...new Set(named)].sort((a, b) => {
      if (!a || !b) return a ? -1 : b ? 1 : 0;
      const [x, y] = [rank(a), rank(b)];
      const at = x.findIndex((n, i) => n !== y[i]);
      return at < 0 ? 0 : x[at] - y[at];
    });
    rules.forEach((rule, i) => (rule.layer = order.indexOf(named[i])));
    roots.set(owner, rules);
    return rules;
  };

  const matching = (of: Element): RuleMatch[] => {
    const owner = of.getRootNode();
    if (!(owner instanceof Document || owner instanceof ShadowRoot)) return [];
    const found: { rule: Rule; weight: number[] }[] = [];
    for (const rule of rulesOf(owner)) {
      try {
        if (!of.matches(rule.selector)) continue;
        const weights = split(rule.selector, ",")
          .filter((one) => of.matches(one))
          .map(specificity)
          .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
        found.push({ rule, weight: weights.at(-1) ?? [0, 0, 0] });
      } catch {
        // a selector that the browser cannot match on its own
      }
    }
    return found
      .sort(
        (a, b) =>
          a.rule.layer - b.rule.layer ||
          a.weight[0] - b.weight[0] ||
          a.weight[1] - b.weight[1] ||
          a.weight[2] - b.weight[2],
      )
      .map(({ rule }) => ({
        rule: { styleSheetId: rule.sheet, selectorList: { text: rule.shown }, style: properties(rule.style) },
      }));
  };
  const inline = (of: Element) => ((of as HTMLElement).style ? properties((of as HTMLElement).style) : undefined);

  const matched: MatchedStyles = { inlineStyle: inline(element), matchedCSSRules: matching(element), inherited: [] };
  const above = (of: Element): Element | null => {
    const parent = of.assignedSlot ?? of.parentNode;
    return parent instanceof ShadowRoot ? parent.host : parent instanceof Element ? parent : null;
  };
  for (let up = above(element); up; up = above(up))
    matched.inherited!.push({ inlineStyle: inline(up), matchedCSSRules: matching(up) });

  // the computed style lists no custom properties, so those that a rule names are read one by one
  const style = getComputedStyle(element);
  const names = new Set<string>(style);
  for (const [name] of JSON.stringify(matched).matchAll(/--[\w-]+/g)) names.add(name);
  const computed = [...names].map((name) => ({ name, value: style.getPropertyValue(name) }));
  return { ok: true, matches, computed, matched, sheets, closed: [...closed] };
}

/** The text of a style sheet of another site, which only the extension may read, or empty. */
async function sheetText(url: string): Promise<string> {
  try {
    const response = await fetch(url, { credentials: "omit", cache: "force-cache" });
    const text = response.ok ? await response.text() : "";
    return text.length > MAX_SHEET ? "" : text;
  } catch {
    return "";
  }
}

/** Reads an element's styles: what applies, and the rules that set it. */
export async function readStyles(tabId: number, params: Params): Promise<CommandResult> {
  const selector = String(params.selector ?? "");
  if (!selector) throw new CommandError("invalid", "Name the element with a selector.");
  const parts = selector.split(">>>").map((part) => part.trim());
  const collect = async (texts: Record<string, string>) => {
    const [ran] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: collectStyles,
      args: [parts, texts],
    });
    const answer = ran?.result as Answer | undefined;
    if (!answer) {
      const threw = (ran as { error?: { message?: string } } | undefined)?.error;
      throw new CommandError("browser_failed", threw?.message ?? "The page did not answer.");
    }
    if (answer.ok) return answer;
    throw answer.error === "invalid"
      ? new CommandError("invalid", `${JSON.stringify(selector)} is not a valid selector.`)
      : new CommandError("not_found", `No element matches ${selector}.`);
  };
  let found = await collect({});
  if (found.closed.length)
    found = await collect(
      Object.fromEntries(await Promise.all(found.closed.map(async (url) => [url, await sheetText(url)] as const))),
    );
  const sheets = new Map<string, SheetHeader>(found.sheets.map((sheet) => [sheet.styleSheetId, sheet]));
  const owners = new Map<string, SheetOwner>();
  for (const { styleSheetId, owner } of found.sheets) {
    const known = sheetOwnerFromNode(owner);
    if (known) owners.set(styleSheetId, known);
  }
  const wanted: string[] | undefined = Array.isArray(params.properties) ? params.properties : undefined;
  const styles = buildStyles(extractStyles(found.matched, sheets, wanted), found.computed, sheets, owners, wanted);
  return { result: { selector, matches: found.matches, ...styles } };
}
