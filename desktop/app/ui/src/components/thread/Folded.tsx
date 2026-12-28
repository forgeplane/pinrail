// A long text of a session's thread, folded until it is opened.

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { watchSize } from "../../lib/watchSize";

/** A reply, a message or a note, folded to about four lines until it is
 *  opened, or to about twelve when it is `tall`. It is measured again as its
 *  size changes, so a reply that fits once the thread is wider shows whole.
 *  `cut` says what the text is only the start of. */
export function Folded({
  cut,
  tall = false,
  button = true,
  children,
}: {
  cut?: "reply" | "message";
  tall?: boolean;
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
  const long = !!cut || overflows;
  return (
    <>
      <div
        ref={box}
        className={`thread-turn-folded ${tall ? "is-tall" : ""} ${open ? "is-open" : long ? "is-folded" : ""}`}
      >
        {children}
      </div>
      {long && button ? (
        <button type="button" className="thread-turn-more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Show less" : cut ? `Show more (the ${cut} was cut)` : "Show more"}
        </button>
      ) : null}
    </>
  );
}
