import { useState } from "react";

/** Which messages of a list are open, and how to open or close one. */
export function useOpened(): [ReadonlySet<number>, (id: number) => void] {
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const toggle = (id: number) =>
    setOpened((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  return [opened, toggle];
}
