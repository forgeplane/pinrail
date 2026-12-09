// Vue 3, then Vue 2: the component instance on the element or an element
// around it, and the file its build records.

import type { Any, Detector } from "./types";

export const vue: Detector = (element) => {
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
  return null;
};
