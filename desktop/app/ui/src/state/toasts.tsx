// What the app says back: a short line that appears, stays long enough to
// read, and goes. For what a person just did, not for what needs deciding;
// anything that needs deciding is a review.

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

export type ToastTone = "ok" | "danger";

/** A button on a toast, such as Move…, which also dismisses it. */
export type ToastAction = { label: string; run: () => void };

export type Toast = {
  id: number;
  text: string;
  tone: ToastTone;
  action?: ToastAction;
};

/** How long a line stays. A failure stays longer: it is worth reading twice.
 *  A line with a button stays longer still, for the time to use it. */
const LIFETIME: Record<ToastTone, number> = { ok: 4000, danger: 7000 };
const WITH_ACTION = 10000;

type Toasts = {
  toasts: Toast[];
  notify: (text: string, tone?: ToastTone, action?: ToastAction) => void;
  dismiss: (id: number) => void;
};

const ToastContext = createContext<Toasts | null>(null);
// notify alone, which never changes: a screen that only says things does not
// render again as toasts come and go
const NotifyContext = createContext<Toasts["notify"] | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const timers = useRef(new Map<number, number>());

  const dismiss = useCallback((id: number) => {
    setToasts((all) => all.filter((t) => t.id !== id));
    const timer = timers.current.get(id);
    if (timer) window.clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  const notify = useCallback(
    (text: string, tone: ToastTone = "ok", action?: ToastAction) => {
      const id = next.current++;
      // the newest at the end; a handful at most, so the oldest go
      setToasts((all) => [...all, { id, text, tone, action }].slice(-4));
      timers.current.set(
        id,
        window.setTimeout(() => dismiss(id), action ? WITH_ACTION : LIFETIME[tone]),
      );
    },
    [dismiss],
  );

  const value = useMemo(() => ({ toasts, notify, dismiss }), [toasts, notify, dismiss]);
  return (
    <NotifyContext.Provider value={notify}>
      <ToastContext.Provider value={value}>{children}</ToastContext.Provider>
    </NotifyContext.Provider>
  );
}

/** Says something to the person: `notify("Plugin removed")`. */
export function useToast(): Toasts["notify"] {
  const notify = useContext(NotifyContext);
  if (!notify) throw new Error("useToast outside ToastProvider");
  return notify;
}

export function useToasts(): Toasts {
  const store = useContext(ToastContext);
  if (!store) throw new Error("useToasts outside ToastProvider");
  return store;
}
