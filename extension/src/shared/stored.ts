// A value in the extension's session storage, for a page of the extension
// to follow.

import { useEffect, useState } from "react";

/** A value in the extension's session storage, as it changes. */
export function useStored<T>(key: string): T | undefined {
  const [value, setValue] = useState<T | undefined>();
  useEffect(() => {
    const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes[key]) setValue(changes[key].newValue as T | undefined);
    };
    chrome.storage.session.onChanged.addListener(changed);
    void chrome.storage.session.get(key).then((stored) => setValue(stored[key] as T | undefined));
    return () => chrome.storage.session.onChanged.removeListener(changed);
  }, [key]);
  return value;
}
