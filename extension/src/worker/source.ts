// The source of a picked element: the component it belongs to and the file
// and line that create it, as a framework's development build records them
// on the page's elements. The picker cannot read these from its isolated
// world, so the worker runs readSource in the page's own world, on the
// picked element. It reads and never writes.

/** Where a picked element comes from. */
export type Source = {
  /** react, vue, svelte, astro or attribute */
  framework: string;
  /** the components around the element, nearest first */
  names: string[];
  file: string | null;
  line: number | null;
  column: number | null;
};

/**
 * Runs in the page: the source of the element `selector` names (shadow
 * roots joined with ` >>> `), or null. Self-contained, as the browser
 * serialises it into the page.
 */
export function readSource(selector: string): Source | null {
  let root: ParentNode = document;
  let element: Element | null = null;
  for (const part of selector.split(" >>> ")) {
    element = root.querySelector(part);
    if (!element) return null;
    root = element.shadowRoot ?? element;
  }
  if (!element) return null;

  type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const own = element as unknown as Any;
  const named = (type: Any | undefined): string | null => {
    if (!type) return null;
    if (typeof type === "function") return (type as Any).displayName || (type as Any).name || null;
    if (typeof type === "object") return named(type.render) || named(type.type) || type.displayName || null;
    return null;
  };
  /** The file and line of a URL in a stack frame, the dev server's path. */
  const located = (url: string) => {
    const m = /(https?:\/\/[^\s)]+?):(\d+):(\d+)/.exec(url);
    if (!m) return null;
    const path = new URL(m[1]).pathname.replace(/^\/@fs/, "");
    return { file: decodeURIComponent(path), line: Number(m[2]), column: Number(m[3]) };
  };

  // React: the fiber the element is drawn from, and the components above it
  const fiberKey = Object.keys(own).find((k) => k.startsWith("__reactFiber$"));
  if (fiberKey) {
    const fiber = own[fiberKey] as Any;
    const names: string[] = [];
    for (let f: Any | null = fiber; f && names.length < 3; f = f.return) {
      const name = typeof f.type === "string" ? null : named(f.type);
      if (name && !names.includes(name)) names.push(name);
    }
    let where: { file: string; line: number; column: number | null } | null = null;
    // React 18 and earlier
    for (let f: Any | null = fiber; f && !where; f = f.return) {
      const s = f._debugSource as Any | undefined;
      if (s?.fileName) where = { file: s.fileName, line: s.lineNumber, column: s.columnNumber ?? null };
    }
    // React 19: the stack where the element was created
    const stack = (fiber._debugStack as Error | undefined)?.stack;
    if (!where && stack) {
      for (const frame of stack.split("\n").slice(1)) {
        if (/node_modules|\/@vite\/|react-jsx|react-dom|\.vite\/deps/.test(frame)) continue;
        where = located(frame);
        if (where) break;
      }
    }
    if (names.length || where)
      return {
        framework: "react",
        names,
        file: where?.file ?? null,
        line: where?.line ?? null,
        column: where?.column ?? null,
      };
  }

  // Vue 3, then Vue 2
  for (let e: Element | null = element; e; e = e.parentElement) {
    const any = e as unknown as Any;
    const instance = any.__vueParentComponent as Any | undefined;
    if (instance) {
      const names: string[] = [];
      for (let i: Any | null = instance; i && names.length < 3; i = i.parent) {
        const name = i.type?.__name || i.type?.name;
        if (name && !names.includes(name)) names.push(name);
      }
      return { framework: "vue", names, file: instance.type?.__file ?? null, line: null, column: null };
    }
    const vue2 = any.__vue__ as Any | undefined;
    if (vue2) {
      const name = vue2.$options?.name || vue2.$options?._componentTag;
      return {
        framework: "vue",
        names: name ? [name] : [],
        file: vue2.$options?.__file ?? null,
        line: null,
        column: null,
      };
    }
  }

  // Svelte, in development
  for (let e: Element | null = element; e; e = e.parentElement) {
    const loc = (e as unknown as Any).__svelte_meta?.loc as Any | undefined;
    if (loc?.file)
      return { framework: "svelte", names: [], file: loc.file, line: loc.line ?? null, column: loc.column ?? null };
  }

  // Astro, and the attributes other build plugins add
  const marked = element.closest(
    "[data-astro-source-file], [data-inspector-relative-path], [data-source], [data-component]",
  );
  if (marked) {
    const astro = marked.getAttribute("data-astro-source-file");
    if (astro) {
      const [line, column] = (marked.getAttribute("data-astro-source-loc") ?? "").split(":").map(Number);
      return { framework: "astro", names: [], file: astro, line: line || null, column: column || null };
    }
    const inspector = marked.getAttribute("data-inspector-relative-path");
    const source = inspector ?? marked.getAttribute("data-source");
    const [file, line, column] = (source ?? "").split(":");
    return {
      framework: "attribute",
      names: [marked.getAttribute("data-component")].filter((n): n is string => !!n),
      file: file || null,
      line: Number(marked.getAttribute("data-inspector-line") ?? line) || null,
      column: Number(column) || null,
    };
  }
  return null;
}
