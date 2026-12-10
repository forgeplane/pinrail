// Servers that put each template between an opening and a closing HTML
// comment, such as Phoenix LiveView and Rails: the templates around an
// element are those that opened before it, at its level or a level above,
// and did not close before it.

/** What a comment says: a template opens, with what it records, or closes. */
export type Mark<T> = { open: string; data: T } | { close: string } | null;

export type Opened<T> = { name: string; data: T; comment: Comment };

/** The templates around `element`, nearest first, at most `max`. */
export function openedAround<T>(element: Element, read: (text: string) => Mark<T>, max: number): Opened<T>[] {
  const around: Opened<T>[] = [];
  const closed = new Map<string, number>();
  for (let node: Node | null = element; node && around.length < max; node = node.parentNode) {
    for (let s = node.previousSibling; s && around.length < max; s = s.previousSibling) {
      if (s.nodeType !== Node.COMMENT_NODE) continue;
      const mark = read(s.textContent?.trim() ?? "");
      if (!mark) continue;
      if ("close" in mark) {
        closed.set(mark.close, (closed.get(mark.close) ?? 0) + 1);
        continue;
      }
      // a template that closed before the element opened before that
      const ended = closed.get(mark.open) ?? 0;
      if (ended > 0) closed.set(mark.open, ended - 1);
      else around.push({ name: mark.open, data: mark.data, comment: s as Comment });
    }
  }
  return around;
}
