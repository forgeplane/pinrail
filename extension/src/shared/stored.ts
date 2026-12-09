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

/** A value in the extension's local storage, as it changes, falling back to `fallback` when unset. */
export function useLocalStored<T>(key: string, fallback: T): T {
  const [value, setValue] = useState<T>(fallback);
  useEffect(() => {
    const changed = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes[key]) setValue((changes[key].newValue as T | undefined) ?? fallback);
    };
    chrome.storage.local.onChanged.addListener(changed);
    void chrome.storage.local.get(key).then((stored) => setValue((stored[key] as T | undefined) ?? fallback));
    return () => chrome.storage.local.onChanged.removeListener(changed);
  }, [key, fallback]);
  return value;
}
