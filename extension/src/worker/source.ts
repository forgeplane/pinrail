// The source of an element: the component it belongs to and the file
// and line that create it, as a framework's development build records them
// on the page's elements. The picker and worker cannot read these from an
// isolated world, so the worker runs lookupSource in the page's own world.
// It reads and never writes.

/** Where a page element comes from. */
export type Source = {
  /** react, vue, svelte, astro or attribute */
  framework: string;
  /** the components around the element, nearest first */
  names: string[];
  file: string | null;
  line: number | null;
  column: number | null;
};

/** Result of looking up an element and its framework source in the page. */
export type SourceLookup =
  { ok: true; matches: number; component: Source | null } | { ok: false; error: "invalid" | "not_found" };

/**
 * Runs in the page: finds the element `selector` names (shadow roots joined
 * with `>>>`) and reads its framework source, or reports whether the selector
 * was invalid or matched nothing. Self-contained, as the browser serialises
 * it into the page.
 */
export function lookupSource(selector: string): SourceLookup {
  const parts = selector.split(">>>").map((part) => part.trim());
  if (!parts.length || parts.some((part) => !part)) return { ok: false, error: "invalid" };

  let root: ParentNode = document;
  let element: Element | null = null;
  let matches = 0;
  for (const part of parts) {
    let found: NodeListOf<Element>;
    try {
      found = root.querySelectorAll(part);
    } catch {
      return { ok: false, error: "invalid" };
    }
    matches = found.length;
    element = found[0] ?? null;
    if (!element) return { ok: false, error: "not_found" };
    root = element.shadowRoot ?? element;
  }
  if (!element) return { ok: false, error: "not_found" };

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
    for (let f: Any | null = fiber; f && !where; f = f.return) {
      const stack = (f._debugStack as Error | undefined)?.stack;
      if (!stack) continue;
      for (const frame of stack.split("\n").slice(1)) {
        if (/node_modules|\/@vite\/|react-jsx|react-dom|\.vite\/deps/.test(frame)) continue;
        where = located(frame);
        if (where) break;
      }
    }
    if (names.length || where)
      return {
        ok: true,
        matches,
        component: {
          framework: "react",
          names,
          file: where?.file ?? null,
          line: where?.line ?? null,
          column: where?.column ?? null,
        },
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
      return {
        ok: true,
        matches,
        component: { framework: "vue", names, file: instance.type?.__file ?? null, line: null, column: null },
      };
    }
    const vue2 = any.__vue__ as Any | undefined;
    if (vue2) {
      const name = vue2.$options?.name || vue2.$options?._componentTag;
      return {
        ok: true,
        matches,
        component: {
          framework: "vue",
          names: name ? [name] : [],
          file: vue2.$options?.__file ?? null,
          line: null,
          column: null,
        },
      };
    }
  }

  // Svelte, in development
  for (let e: Element | null = element; e; e = e.parentElement) {
    const loc = (e as unknown as Any).__svelte_meta?.loc as Any | undefined;
    if (loc?.file)
      return {
        ok: true,
        matches,
        component: {
          framework: "svelte",
          names: [],
          file: loc.file,
          line: loc.line ?? null,
          column: loc.column ?? null,
        },
      };
  }

  // Astro, and the attributes other build plugins add
  const marked = element.closest(
    "[data-astro-source-file], [data-inspector-relative-path], [data-source], [data-component]",
  );
  if (marked) {
    const astro = marked.getAttribute("data-astro-source-file");
    if (astro) {
      const [line, column] = (marked.getAttribute("data-astro-source-loc") ?? "").split(":").map(Number);
      return {
        ok: true,
        matches,
        component: { framework: "astro", names: [], file: astro, line: line || null, column: column || null },
      };
    }
    const inspector = marked.getAttribute("data-inspector-relative-path");
    const source = inspector ?? marked.getAttribute("data-source");
    const [file, line, column] = (source ?? "").split(":");
    return {
      ok: true,
      matches,
      component: {
        framework: "attribute",
        names: [marked.getAttribute("data-component")].filter((n): n is string => !!n),
        file: file || null,
        line: Number(marked.getAttribute("data-inspector-line") ?? line) || null,
        column: Number(column) || null,
      },
    };
  }
  return { ok: true, matches, component: null };
}

/** Convenience wrapper returning only the component source, or null. */
export function readSource(selector: string): Source | null {
  const found = lookupSource(selector);
  return found.ok ? found.component : null;
}
