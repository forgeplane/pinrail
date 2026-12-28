// A long text of a session's thread, folded until it is opened.

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { watchSize } from "../../lib/watchSize";

/** A reply or a message, folded to about four lines until it is opened. It is
 *  measured again as its width changes, so a reply that fits once the
 *  thread is wider shows whole. `cut` says that the text itself is
 *  only the start of a longer one. */
export function Folded({
  cut = false,
  button = true,
  children,
}: {
  cut?: boolean;
  /** false where nothing can be clicked, such as in a tooltip */
  button?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    // open, it is not cut at all: keep what it measured folded
    if (!el || open) return;
    const measure = () => setOverflows(el.scrollHeight > el.clientHeight + 1);
    measure();
    return watchSize(el, measure);
  }, [open]);
  const long = cut || overflows;
  return (
    <>
      <div ref={box} className={`thread-turn-folded ${open ? "is-open" : long ? "is-folded" : ""}`}>
        {children}
      </div>
      {long && button ? (
        <button type="button" className="thread-turn-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Show less" : cut ? "Show more (the reply was cut)" : "Show more"}
        </button>
      ) : null}
    </>
  );
}
