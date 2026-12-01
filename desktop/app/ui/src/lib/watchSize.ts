// One ResizeObserver for many elements: watching each folded reply of a long
// thread with its own observer costs an observer each, and they all report
// in the same frame anyway.

const callbacks = new Map<Element, () => void>();
let observer: ResizeObserver | null = null;

/** Calls `onResize` each time `el` changes size, and once when it is first
 *  watched, until the returned function stops it. */
export function watchSize(el: Element, onResize: () => void): () => void {
  observer ??= new ResizeObserver((entries) => {
    for (const entry of entries) callbacks.get(entry.target)?.();
  });
  callbacks.set(el, onResize);
  observer.observe(el);
  return () => {
    callbacks.delete(el);
    observer?.unobserve(el);
  };
}
