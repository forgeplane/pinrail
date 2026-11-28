// A link that opens in the Pinrail app, such as a review's pinrail://
// address. Chrome hands a link of another app to the system only from a
// tab, after asking the person, so the link opens in the tab beside the
// panel; the page in it stays as it was.

import type { ReactNode } from "react";

/** Opens an app's link, such as pinrail://reviews/<id>, from the active tab. */
export async function openInApp(url: string) {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id !== undefined) await chrome.tabs.update(tab.id, { url });
  else await chrome.tabs.create({ url });
}

export function AppLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a
      className={className}
      href={href}
      onClick={(event) => {
        event.preventDefault();
        void openInApp(href);
      }}
    >
      {children}
    </a>
  );
}
