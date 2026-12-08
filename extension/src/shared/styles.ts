// Processing the browser debugger's matched and computed styles for an
// element: clean shorthand values, inherited rules for referenced custom
// properties or requested inheritable properties, and stylesheet sources
// including dev-server `<style>` attributes such as Vite's `data-vite-dev-id`.

export type CssProperty = {
  name: string;
  value: string;
  text?: string;
  disabled?: boolean;
  parsedOk?: boolean;
  important?: boolean;
};

export type CssStyle = {
  cssProperties?: CssProperty[];
  range?: { startLine?: number };
};

export type CssRule = {
  origin?: string;
  styleSheetId?: string;
  selectorList?: { text?: string; range?: { startLine?: number } };
  style?: CssStyle;
};

export type RuleMatch = { rule: CssRule };

export type InheritedEntry = {
  inlineStyle?: CssStyle;
  matchedCSSRules?: RuleMatch[];
};

export type MatchedStyles = {
  inlineStyle?: CssStyle;
  matchedCSSRules?: RuleMatch[];
  inherited?: InheritedEntry[];
};

export type SheetHeader = {
  styleSheetId: string;
  sourceURL?: string;
  isInline?: boolean;
  startLine?: number;
  ownerNode?: number;
};

export type SheetOwner = {
  label: string;
  isFile: boolean;
};

export type StyleRule = {
  selector: string;
  source: string;
  properties: Record<string, string>;
};

export type StylesResult = {
  computed: Record<string, string>;
  inline: Record<string, string>;
  rules: StyleRule[];
  inherited: StyleRule[];
};

type RawOwnRule = { rule: CssRule; properties: Record<string, string> };
type RawInherited =
  | { kind: "rule"; rule: CssRule; properties: Record<string, string> }
  | { kind: "inline"; label: string; properties: Record<string, string> };

export type ExtractedStyles = {
  rawRules: RawOwnRule[];
  inline: Record<string, string>;
  rawInherited: RawInherited[];
  ownNames: string[];
  neededVars: string[];
  sheetIds: string[];
};

const VAR_USE = /var\(\s*(--[^\s,)]+)/g;

/** Standard CSS properties that inherit from ancestor elements. */
const INHERITED_PROPERTIES = new Set([
  "accent-color",
  "border-collapse",
  "border-spacing",
  "caption-side",
  "color",
  "color-scheme",
  "cursor",
  "direction",
  "empty-cells",
  "fill",
  "font",
  "font-family",
  "font-feature-settings",
  "font-kerning",
  "font-optical-sizing",
  "font-size",
  "font-stretch",
  "font-style",
  "font-variant",
  "font-variant-caps",
  "font-variant-numeric",
  "font-weight",
  "hyphens",
  "letter-spacing",
  "line-height",
  "list-style",
  "list-style-image",
  "list-style-position",
  "list-style-type",
  "orphans",
  "overflow-wrap",
  "pointer-events",
  "quotes",
  "stroke",
  "tab-size",
  "text-align",
  "text-indent",
  "text-rendering",
  "text-shadow",
  "text-transform",
  "user-select",
  "visibility",
  "white-space",
  "widows",
  "word-break",
  "word-spacing",
  "writing-mode",
]);

/** Attributes on a `<style>` element that identify its source file in dev builds. */
const OWNER_SOURCE_ATTRIBUTES = ["data-vite-dev-id", "data-href", "data-source"];

const FOUR_SIDED: Record<string, [string, string, string, string]> = {
  padding: ["padding-top", "padding-right", "padding-bottom", "padding-left"],
  margin: ["margin-top", "margin-right", "margin-bottom", "margin-left"],
  inset: ["top", "right", "bottom", "left"],
  "border-width": ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"],
  "border-style": ["border-top-style", "border-right-style", "border-bottom-style", "border-left-style"],
  "scroll-margin": ["scroll-margin-top", "scroll-margin-right", "scroll-margin-bottom", "scroll-margin-left"],
  "scroll-padding": ["scroll-padding-top", "scroll-padding-right", "scroll-padding-bottom", "scroll-padding-left"],
};

const TWO_VALUED: Record<string, [string, string]> = {
  gap: ["row-gap", "column-gap"],
  overflow: ["overflow-x", "overflow-y"],
  "place-items": ["align-items", "justify-items"],
  "place-content": ["align-content", "justify-content"],
  "place-self": ["align-self", "justify-self"],
  "padding-block": ["padding-block-start", "padding-block-end"],
  "padding-inline": ["padding-inline-start", "padding-inline-end"],
  "margin-block": ["margin-block-start", "margin-block-end"],
  "margin-inline": ["margin-inline-start", "margin-inline-end"],
  "inset-block": ["inset-block-start", "inset-block-end"],
  "inset-inline": ["inset-inline-start", "inset-inline-end"],
  "scroll-margin-block": ["scroll-margin-block-start", "scroll-margin-block-end"],
  "scroll-margin-inline": ["scroll-margin-inline-start", "scroll-margin-inline-end"],
  "scroll-padding-block": ["scroll-padding-block-start", "scroll-padding-block-end"],
  "scroll-padding-inline": ["scroll-padding-inline-start", "scroll-padding-inline-end"],
  "overscroll-behavior": ["overscroll-behavior-x", "overscroll-behavior-y"],
};

const BACKGROUND_LONGHANDS: [string, string[]][] = [
  ["background-color", ["rgba(0, 0, 0, 0)", "transparent"]],
  ["background-image", ["none"]],
  ["background-position-x", ["0%"]],
  ["background-position-y", ["0%"]],
  ["background-size", ["auto"]],
  ["background-repeat", ["repeat"]],
  ["background-attachment", ["scroll"]],
  ["background-origin", ["padding-box"]],
  ["background-clip", ["border-box"]],
  ["background-blend-mode", ["normal"]],
];

const SIDES = ["top", "right", "bottom", "left"] as const;

/** The properties a style writes out, without the ones a shorthand implies. */
export function declared(style: CssStyle | undefined): Record<string, string> {
  const properties: Record<string, string> = {};
  for (const property of style?.cssProperties ?? []) {
    if (property.text === undefined || property.disabled || property.parsedOk === false) continue;
    const value = property.value.trim();
    properties[property.name] = property.important ? `${value} !important` : value;
  }
  return properties;
}

/** Custom property names referenced by `var(--...)` in `values`. */
export function referencedVars(values: Iterable<string>): string[] {
  const found = new Set<string>();
  for (const value of values) {
    for (const match of value.matchAll(VAR_USE)) found.add(match[1]);
  }
  return [...found];
}

/** Identifies a `<style>` element's source from its `DOM.describeNode` node. */
export function sheetOwnerFromNode(node: { localName?: string; attributes?: string[] } | undefined): SheetOwner | null {
  if (!node) return null;
  const attrs = new Map<string, string>();
  const flat = node.attributes ?? [];
  for (let i = 0; i + 1 < flat.length; i += 2) attrs.set(flat[i], flat[i + 1]);
  for (const attr of OWNER_SOURCE_ATTRIBUTES) {
    const value = attrs.get(attr)?.trim();
    if (value) return { label: value, isFile: true };
  }
  if (node.localName?.toLowerCase() === "style") return { label: "a <style> element", isFile: false };
  return null;
}

/** Where a rule is written: its file and line, or what holds it. */
export function ruleSource(
  rule: CssRule,
  sheets: Map<string, SheetHeader>,
  owners: Map<string, SheetOwner> = new Map(),
): string {
  if (rule.origin === "user-agent") return "the browser";
  const sheet = rule.styleSheetId ? sheets.get(rule.styleSheetId) : undefined;
  const line = rule.selectorList?.range?.startLine ?? rule.style?.range?.startLine;
  if (sheet?.sourceURL) {
    // a <style> element's lines count from where it starts in the page
    const at = line === undefined ? "" : `:${line + 1 + (sheet.isInline ? (sheet.startLine ?? 0) : 0)}`;
    return `${sheet.sourceURL}${at}`;
  }
  const owner = rule.styleSheetId ? owners.get(rule.styleSheetId) : undefined;
  if (owner?.isFile) {
    const at = line === undefined ? "" : `:${line + 1}`;
    return `${owner.label}${at}`;
  }
  if (owner) return owner.label;
  return sheet?.isInline ? "a <style> element" : "a style sheet made by a script";
}

function filterProperties(properties: Record<string, string>, keep: (name: string) => boolean): Record<string, string> {
  return Object.fromEntries(Object.entries(properties).filter(([name]) => keep(name)));
}

/**
 * Selects the element's own rules and relevant inherited rules from
 * `CSS.getMatchedStylesForNode`, and lists the stylesheet ids that need
 * owner-node inspection because they carry no `sourceURL`.
 */
export function extractStyles(
  matched: MatchedStyles,
  sheets: Map<string, SheetHeader>,
  wanted?: string[],
): ExtractedStyles {
  const keepOwn = (properties: Record<string, string>) =>
    wanted ? filterProperties(properties, (name) => wanted.includes(name)) : properties;

  const ownAllRules = (matched.matchedCSSRules ?? [])
    .filter(({ rule }) => rule.origin !== "user-agent")
    .map(({ rule }) => ({ rule, properties: declared(rule.style) }));
  const ownAllInline = declared(matched.inlineStyle);

  const rawRules = ownAllRules
    .map(({ rule, properties }) => ({ rule, properties: keepOwn(properties) }))
    .filter(({ properties }) => Object.keys(properties).length > 0);
  const inline = keepOwn(ownAllInline);

  // Properties the element's own rules set (used for computed styles when no --property list was given)
  const ownNames = [
    ...new Set([...ownAllRules.flatMap(({ properties }) => Object.keys(properties)), ...Object.keys(ownAllInline)]),
  ];

  // Collect custom properties referenced via var(--...) and any explicitly requested inheritable properties
  const neededVars = new Set<string>();
  const inheritedStandard = new Set<string>();
  for (const name of wanted ?? []) {
    if (name.startsWith("--")) neededVars.add(name);
    else if (INHERITED_PROPERTIES.has(name)) inheritedStandard.add(name);
  }
  for (const v of referencedVars([
    ...rawRules.flatMap(({ properties }) => Object.values(properties)),
    ...Object.values(inline),
  ])) {
    neededVars.add(v);
  }

  // Ancestor entries parsed once for fixed-point var(--...) resolution and filtering
  const ancestors = (matched.inherited ?? []).map((entry) => ({
    rules: (entry.matchedCSSRules ?? [])
      .filter(({ rule }) => rule.origin !== "user-agent")
      .map(({ rule }) => ({ rule, properties: declared(rule.style) })),
    inline: declared(entry.inlineStyle),
  }));

  // Follow chained custom properties (e.g. --brand: var(--accent)) until fixed point
  const allDeclarations: Record<string, string>[] = [
    ...ownAllRules.map((r) => r.properties),
    ownAllInline,
    ...ancestors.flatMap((a) => [...a.rules.map((r) => r.properties), a.inline]),
  ];
  for (;;) {
    const before = neededVars.size;
    for (const declarations of allDeclarations) {
      for (const [name, value] of Object.entries(declarations)) {
        if (!neededVars.has(name) && !inheritedStandard.has(name)) continue;
        for (const next of referencedVars([value])) neededVars.add(next);
      }
    }
    if (neededVars.size === before) break;
  }

  const keepInherited = (properties: Record<string, string>) =>
    filterProperties(properties, (name) => neededVars.has(name) || inheritedStandard.has(name));

  // Reverse ancestors so farthest comes first and winning (closest) comes last
  const rawInherited: RawInherited[] = [];
  for (let i = ancestors.length - 1; i >= 0; i--) {
    const ancestor = ancestors[i];
    for (const { rule, properties } of ancestor.rules) {
      const kept = keepInherited(properties);
      if (Object.keys(kept).length > 0) rawInherited.push({ kind: "rule", rule, properties: kept });
    }
    const keptInline = keepInherited(ancestor.inline);
    if (Object.keys(keptInline).length > 0) {
      const label =
        i === 0 ? "the parent element's style attribute" : `an ancestor's style attribute (${i + 1} levels up)`;
      rawInherited.push({ kind: "inline", label, properties: keptInline });
    }
  }

  // Only inspect owner nodes for sheets referenced by kept rules that have no sourceURL
  const sheetIds = new Set<string>();
  const checkSheet = (rule: CssRule) => {
    const id = rule.styleSheetId;
    if (!id) return;
    const sheet = sheets.get(id);
    if (sheet && !sheet.sourceURL && typeof sheet.ownerNode === "number") sheetIds.add(id);
  };
  for (const { rule } of rawRules) checkSheet(rule);
  for (const entry of rawInherited) if (entry.kind === "rule") checkSheet(entry.rule);

  return { rawRules, inline, rawInherited, ownNames, neededVars: [...neededVars], sheetIds: [...sheetIds] };
}

function collapseFour(top: string, right: string, bottom: string, left: string): string {
  if (top === right && top === bottom && top === left) return top;
  if (top === bottom && right === left) return `${top} ${right}`;
  if (right === left) return `${top} ${right} ${bottom}`;
  return `${top} ${right} ${bottom} ${left}`;
}

function collapseTwo(first: string, second: string): string {
  return first === second ? first : `${first} ${second}`;
}

function borderSideValue(all: Map<string, string>, side: (typeof SIDES)[number]): string | undefined {
  const width = all.get(`border-${side}-width`);
  const style = all.get(`border-${side}-style`);
  const color = all.get(`border-${side}-color`);
  if (width === undefined || style === undefined || color === undefined) return undefined;
  return style === "none" ? "none" : `${width} ${style} ${color}`;
}

function addComputed(name: string, all: Map<string, string>, out: Record<string, string>): void {
  const direct = all.get(name);
  if (direct !== undefined) {
    const value = name.startsWith("--") ? direct.trim() : direct;
    if (!name.startsWith("--") || value !== "") out[name] = value;
    return;
  }

  const four = FOUR_SIDED[name];
  if (four) {
    const values = four.map((key) => all.get(key));
    if (values.every((v): v is string => v !== undefined)) {
      out[name] = collapseFour(values[0], values[1], values[2], values[3]);
      return;
    }
  }

  const two = TWO_VALUED[name];
  if (two) {
    const first = all.get(two[0]);
    const second = all.get(two[1]);
    if (first !== undefined && second !== undefined) {
      out[name] = collapseTwo(first, second);
      return;
    }
  }

  if (name === "border-radius") {
    const corners = [
      "border-top-left-radius",
      "border-top-right-radius",
      "border-bottom-right-radius",
      "border-bottom-left-radius",
    ] as const;
    const values = corners.map((key) => all.get(key));
    if (values.every((v): v is string => v !== undefined)) {
      if (values.some((v) => /\s/.test(v))) {
        for (let i = 0; i < corners.length; i++) out[corners[i]] = values[i];
      } else {
        out["border-radius"] = collapseFour(values[0], values[1], values[2], values[3]);
      }
      return;
    }
  }

  if (name === "border-color") {
    const sides = SIDES.map((s) => `border-${s}-color` as const);
    const values = sides.map((key) => all.get(key));
    if (values.every((v): v is string => v !== undefined)) {
      if (values.every((v) => v === values[0])) out["border-color"] = values[0];
      else for (let i = 0; i < sides.length; i++) out[sides[i]] = values[i];
      return;
    }
  }

  if (name === "border") {
    const values = SIDES.map((side) => borderSideValue(all, side));
    if (values.every((v): v is string => v !== undefined)) {
      if (values.every((v) => v === values[0])) out.border = values[0];
      else for (let i = 0; i < SIDES.length; i++) out[`border-${SIDES[i]}`] = values[i];
      return;
    }
  }

  if (name === "border-top" || name === "border-right" || name === "border-bottom" || name === "border-left") {
    const side = name.slice("border-".length) as (typeof SIDES)[number];
    const value = borderSideValue(all, side);
    if (value !== undefined) {
      out[name] = value;
      return;
    }
  }

  if (name === "outline") {
    const width = all.get("outline-width");
    const style = all.get("outline-style");
    const color = all.get("outline-color");
    if (width !== undefined && style !== undefined && color !== undefined) {
      out.outline = style === "none" ? "none" : `${width} ${style} ${color}`;
      return;
    }
  }

  if (name === "flex") {
    const grow = all.get("flex-grow");
    const shrink = all.get("flex-shrink");
    const basis = all.get("flex-basis");
    if (grow !== undefined && shrink !== undefined && basis !== undefined) {
      out.flex = `${grow} ${shrink} ${basis}`;
      return;
    }
  }

  if (name === "flex-flow") {
    const direction = all.get("flex-direction");
    const wrap = all.get("flex-wrap");
    if (direction !== undefined && wrap !== undefined) {
      out["flex-flow"] = `${direction} ${wrap}`;
      return;
    }
  }

  if (name === "grid-column" || name === "grid-row") {
    const start = all.get(`${name}-start`);
    const end = all.get(`${name}-end`);
    if (start !== undefined && end !== undefined) {
      out[name] = end === "auto" ? start : `${start} / ${end}`;
      return;
    }
  }

  if (name === "background") {
    let emitted = false;
    for (const [long, initials] of BACKGROUND_LONGHANDS) {
      const value = all.get(long);
      if (value !== undefined && !initials.includes(value)) {
        out[long] = value;
        emitted = true;
      }
    }
    if (!emitted) {
      const color = all.get("background-color");
      if (color !== undefined) out["background-color"] = color;
    }
    return;
  }

  if (name === "font") {
    const keep: [string, string[] | null][] = [
      ["font-style", ["normal"]],
      ["font-variant-caps", ["normal"]],
      ["font-weight", ["400"]],
      ["font-stretch", ["100%", "normal"]],
      ["font-size", null],
      ["line-height", null],
      ["font-family", null],
    ];
    let emitted = false;
    for (const [long, initials] of keep) {
      const value = all.get(long);
      if (value !== undefined && (initials === null || !initials.includes(value))) {
        out[long] = value;
        emitted = true;
      }
    }
    if (emitted) return;
  }

  if (name === "text-decoration") {
    const line = all.get("text-decoration-line");
    if (line !== undefined) {
      out["text-decoration-line"] = line;
      if (line !== "none") {
        const style = all.get("text-decoration-style");
        if (style && style !== "solid") out["text-decoration-style"] = style;
        const color = all.get("text-decoration-color");
        if (color) out["text-decoration-color"] = color;
        const thickness = all.get("text-decoration-thickness");
        if (thickness && thickness !== "auto") out["text-decoration-thickness"] = thickness;
      }
      return;
    }
  }

  if (name === "list-style") {
    const type = all.get("list-style-type");
    if (type !== undefined) {
      out["list-style-type"] = type;
      const position = all.get("list-style-position");
      if (position && position !== "outside") out["list-style-position"] = position;
      const image = all.get("list-style-image");
      if (image && image !== "none") out["list-style-image"] = image;
      return;
    }
  }

  if (name === "transition") {
    const duration = all.get("transition-duration");
    const delay = all.get("transition-delay");
    if (duration === "0s" && (delay === undefined || delay === "0s")) {
      out.transition = "none";
      return;
    }
    const keys = ["transition-property", "transition-duration", "transition-timing-function", "transition-delay"];
    let emitted = false;
    for (const key of keys) {
      const value = all.get(key);
      if (value !== undefined) {
        out[key] = value;
        emitted = true;
      }
    }
    if (emitted) return;
  }

  if (name === "animation") {
    const animName = all.get("animation-name");
    if (animName === "none") {
      out.animation = "none";
      return;
    }
    const animLonghands: [string, string[] | null][] = [
      ["animation-name", null],
      ["animation-duration", null],
      ["animation-timing-function", ["ease"]],
      ["animation-delay", ["0s"]],
      ["animation-iteration-count", ["1"]],
      ["animation-direction", ["normal"]],
      ["animation-fill-mode", ["none"]],
      ["animation-play-state", ["running"]],
    ];
    let emitted = false;
    for (const [long, initials] of animLonghands) {
      const value = all.get(long);
      if (value !== undefined && (initials === null || !initials.includes(value))) {
        out[long] = value;
        emitted = true;
      }
    }
    if (emitted) return;
  }

  // Fallback for any other shorthand not listed above
  for (const [long, value] of all) if (long.startsWith(`${name}-`)) out[long] = value;
}

/** Keeps the winning (latest) copy when universal rules repeat across ancestors. */
function dedupeRules(rules: StyleRule[]): StyleRule[] {
  const seen = new Set<string>();
  const kept: StyleRule[] = [];
  for (let i = rules.length - 1; i >= 0; i--) {
    const rule = rules[i];
    const key = `${rule.selector}\0${rule.source}\0${JSON.stringify(rule.properties)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(rule);
  }
  return kept.reverse();
}

/** Builds the final `pinrail browser styles` payload from extracted rules and resolved owners. */
export function buildStyles(
  extracted: ExtractedStyles,
  computedStyle: { name: string; value: string }[],
  sheets: Map<string, SheetHeader>,
  owners: Map<string, SheetOwner>,
  wanted?: string[],
): StylesResult {
  const all = new Map(computedStyle.map((p) => [p.name, p.value]));
  const names = wanted ?? [...new Set([...extracted.ownNames, ...extracted.neededVars])];
  const computed: Record<string, string> = {};
  for (const name of names) addComputed(name, all, computed);

  const rules: StyleRule[] = extracted.rawRules.map(({ rule, properties }) => ({
    selector: rule.selectorList?.text ?? "",
    source: ruleSource(rule, sheets, owners),
    properties,
  }));

  const inherited = dedupeRules(
    extracted.rawInherited.map((entry) =>
      entry.kind === "rule"
        ? {
            selector: entry.rule.selectorList?.text ?? "",
            source: ruleSource(entry.rule, sheets, owners),
            properties: entry.properties,
          }
        : {
            selector: "",
            source: entry.label,
            properties: entry.properties,
          },
    ),
  );

  return { computed, inline: extracted.inline, rules, inherited };
}

/** Convenience entry point when stylesheet owner nodes are already known. */
export function analyzeStyles(input: {
  computedStyle: { name: string; value: string }[];
  matched: MatchedStyles;
  sheets: Map<string, SheetHeader>;
  owners?: Map<string, SheetOwner>;
  wanted?: string[];
}): StylesResult {
  const extracted = extractStyles(input.matched, input.sheets, input.wanted);
  return buildStyles(extracted, input.computedStyle, input.sheets, input.owners ?? new Map(), input.wanted);
}
