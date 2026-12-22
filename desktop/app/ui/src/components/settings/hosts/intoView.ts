/** Scrolls what opens under a row into view, as its ref. */
export const intoView = (element: HTMLElement | null) => element?.scrollIntoView({ block: "nearest" });
