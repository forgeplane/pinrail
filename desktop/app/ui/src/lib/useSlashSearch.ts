// The / key focuses a page's search field, unless the person is typing in
// another field. A page behind a modal dialog leaves the key to the dialog;
// a field inside the dialog passes `inDialog`.

import { type RefObject } from "react";
import { modalOpen, isTyping } from "./keys";
import { useWindowKey } from "./useWindowKey";

export function useSlashSearch(field: RefObject<HTMLInputElement | null>, { inDialog = false } = {}) {
  useWindowKey((event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!inDialog && modalOpen()) return;
    const el = event.target as HTMLElement | null;
    if (event.defaultPrevented || event.isComposing || isTyping(el)) return;
    if (
      inDialog &&
      el &&
      el !== document.body &&
      el.closest('[role="dialog"]') !== field.current?.closest('[role="dialog"]')
    )
      return;
    if (!field.current || field.current.disabled) return;
    event.preventDefault();
    field.current.focus();
    field.current.select();
  });
}
