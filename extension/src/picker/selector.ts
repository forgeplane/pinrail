// Builds a CSS selector that matches exactly one element, and that still
// matches it after a rebuild of the page: test attributes, ids and classes
// that a person wrote, a short ancestor path, and `:nth-of-type()` last.

/** Joins the selectors of an element inside shadow roots, one per root. */
export const SHADOW_JOIN = " >>> ";

const TEST_ATTRIBUTES = ["data-testid", "data-test", "data-cy", "data-qa"];

/** Ids and classes that a framework or a component library generates. */
const GENERATED = /^(?:radix-|headlessui-|react-aria|mui-\d|ember\d|jss\d|sc-[A-Za-z0-9]{5,}$)/;

/** Classes of a utility framework, such as Tailwind's `px-4` and `flex`. */
const UTILITY = new RegExp(
  "^-?(?:[mp][xytrblse]?|gap|space-[xy]|[wh]|(?:min|max)-[wh]|size|text|font|bg|border|rounded|shadow|opacity|z" +
    "|top|right|bottom|left|inset|flex|grid|col|row|items|justify|self|place|content|order|overflow|leading" +
    "|tracking|cursor|transition|duration|ease|ring|divide|object|basis|grow|shrink|translate|scale|rotate|fill" +
    "|stroke|aspect|whitespace|outline|select|animate|list|decoration)-[\\w-]+$" +
    "|^(?:flex|grid|block|inline|inline-block|inline-flex|hidden|relative|absolute|fixed|sticky|static|italic" +
    "|underline|uppercase|lowercase|capitalize|truncate|grow|shrink|border|rounded|shadow|transition|visible" +
    "|invisible|container|sr-only)$",
);

type Root = Document | ShadowRoot;

/**
 * The selector of `element` in its document. For an element inside shadow
 * roots, it has one selector per root, from the document inwards, joined
 * with ` >>> `.
 */
export function selectorFor(element: Element): string {
  const parts: string[] = [];
  let current: Element | null = element;
  while (current) {
    const root = current.getRootNode() as Root;
    parts.unshift(selectorIn(current, root));
    // not `instanceof`: an element of an iframe has that frame's classes
    current = root.nodeType === 11 && "host" in root ? root.host : null;
  }
  return parts.join(SHADOW_JOIN);
}

/** Whether an id or a class looks written by hand, not generated. */
export function isHandWritten(name: string): boolean {
  // a generated id such as `:r1:`, or a utility class such as `md:w-1/2`
  if (!/^[A-Za-z_][\w-]*$/.test(name)) return false;
  if (/\d{4,}/.test(name) || GENERATED.test(name)) return false;
  return !name.split(/[-_]+/).some(looksHashed);
}

/** Whether a part of a name is a hash, such as `1x2y3z` or `3fK2a`. */
function looksHashed(part: string): boolean {
  if (part.length < 5) return false;
  const runs = part.match(/\d+|[A-Za-z]+/g) ?? [];
  // digits and letters that alternate, as in `1tjks9x`
  if (runs.length >= 3) return true;
  return part.length >= 6 && runs.length === 2 && /^[0-9a-f]+$/i.test(part);
}

function selectorIn(element: Element, root: Root): string {
  const unique = (selector: string, target = element) => {
    try {
      const found = root.querySelectorAll(selector);
      return found.length === 1 && found[0] === target;
    } catch {
      return false;
    }
  };

  const own = steps(element);
  for (const step of own) if (unique(step)) return step;

  // the element's step under one ancestor's, the nearest ancestor first
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const combinator = ancestor === element.parentElement ? " > " : " ";
    for (const anchor of steps(ancestor)) {
      // a bare div or span says nothing about where the element is
      if (anchor === "div" || anchor === "span") continue;
      for (const step of own) {
        const selector = anchor + combinator + step;
        if (unique(selector)) return selector;
      }
    }
  }

  // the path of children, with each step's position where its siblings
  // need it, up to an ancestor that one step identifies
  const path: string[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) {
    const current = node;
    const anchor = current === element ? undefined : steps(current).find((step) => unique(step, current));
    if (anchor) {
      path.unshift(anchor);
      break;
    }
    path.unshift(amongSiblings(current));
    // a position alone says little, so it always comes with its parent
    if (path.length > 1 && unique(path.join(" > "))) break;
  }
  return path.join(" > ");
}

/** The ways to name an element by itself, the most stable first. */
function steps(element: Element): string[] {
  const found: string[] = [];
  for (const attribute of TEST_ATTRIBUTES) {
    const value = element.getAttribute(attribute);
    if (value) found.push(`[${attribute}=${quote(value)}]`);
  }
  if (isHandWritten(element.id)) found.push(`#${element.id}`);
  const tag = tagOf(element);
  const classes = classSteps(element);
  for (let count = 1; count <= Math.min(classes.length, 3); count++) {
    found.push(tag + classes.slice(0, count).join(""));
  }
  found.push(tag);
  return found;
}

/** The element's tag and first class, with `:nth-of-type()` if its siblings share them. */
function amongSiblings(element: Element): string {
  const step = tagOf(element) + (classSteps(element)[0] ?? "");
  const siblings = Array.from(element.parentNode?.children ?? []);
  if (siblings.filter((sibling) => sibling.matches(step)).length < 2) return step;
  const sameTag = siblings.filter((sibling) => sibling.localName === element.localName);
  return `${step}:nth-of-type(${sameTag.indexOf(element) + 1})`;
}

/**
 * The element's classes as selector steps. A generated class is left out,
 * a CSS module's class is reduced to the part before its hash, and utility
 * classes are left out of a long list of them.
 */
function classSteps(element: Element): string[] {
  const classes = Array.from(element.classList);
  const utilities = classes.filter((name) => UTILITY.test(name) || !/^[\w-]+$/.test(name));
  const mostlyUtilities = classes.length >= 4 && utilities.length * 2 >= classes.length;
  const found: string[] = [];
  for (const name of classes) {
    if (mostlyUtilities && utilities.includes(name)) continue;
    if (isHandWritten(name)) found.push(`.${name}`);
    else {
      const prefix = modulePrefix(name);
      if (prefix) found.push(`[class*=${quote(prefix)}]`);
    }
  }
  return found;
}

/**
 * The part of a CSS module's class that a person wrote: `Button_root__` of
 * `Button_root__3fK2a`, and `_save_` of Vite's `_save_1k3j2_12`.
 */
function modulePrefix(name: string): string | undefined {
  const match =
    /^([A-Za-z][\w-]*?__)[A-Za-z0-9-]{5,}$/.exec(name) ?? /^(_[A-Za-z][\w-]*?_)[a-z0-9]{5,}_\d+$/.exec(name);
  if (!match || !isHandWritten(match[1].replace(/^_+|_+$/g, ""))) return undefined;
  return match[1];
}

function tagOf(element: Element): string {
  // a custom element's name may hold characters that a selector must escape
  return /^[A-Za-z][\w-]*$/.test(element.localName) ? element.localName : "*";
}

function quote(value: string): string {
  return `"${value.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\a ")}"`;
}
