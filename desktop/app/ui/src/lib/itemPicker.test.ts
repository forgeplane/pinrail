import { describe, expect, test } from "vitest";
import type { WorkItem } from "../api/types";
import { fuzzyMatch } from "./fuzzy";
import { insertKey, offers, pickerQuery } from "./itemPicker";

describe("fuzzyMatch", () => {
  test("matches the letters in order, and not out of order", () => {
    expect(fuzzyMatch("lgn", "Fix the login")?.indices).toEqual([8, 10, 12]);
    expect(fuzzyMatch("ngl", "Fix the login")).toBeNull();
  });

  test("scores letters together, and at the start of a word, higher", () => {
    const together = fuzzyMatch("log", "Fix the login")!.score;
    const apart = fuzzyMatch("log", "a lot of gear")!.score;
    const inside = fuzzyMatch("gin", "Fix the login")!.score;
    expect(together).toBeGreaterThan(apart);
    expect(together).toBeGreaterThan(inside);
  });
});

describe("pickerQuery", () => {
  test("finds the query after a # that starts a word, before the cursor", () => {
    expect(pickerQuery("see #log", 8)).toEqual({ at: 4, query: "log" });
    expect(pickerQuery("#", 1)).toEqual({ at: 0, query: "" });
    expect(pickerQuery("line\n#PIN-4", 11)).toEqual({ at: 5, query: "PIN-4" });
  });

  test("finds the query after another trigger, such as @", () => {
    expect(pickerQuery("see @spec", 9, "@")).toEqual({ at: 4, query: "spec" });
    expect(pickerQuery("me@example", 10, "@")).toBeNull();
    expect(pickerQuery("see #log", 8, "@")).toBeNull();
  });

  test("with spaces allowed, the query goes on past a single space, but not past two or a line", () => {
    expect(pickerQuery("see #ignore la", 14, "#", { spaces: true })).toEqual({ at: 4, query: "ignore la" });
    expect(pickerQuery("see #ignore  la", 15, "#", { spaces: true })).toBeNull();
    expect(pickerQuery("see #ignore\nla", 14, "#", { spaces: true })).toBeNull();
  });

  test("finds none inside a word, after a space, or in a heading", () => {
    expect(pickerQuery("issue#4", 7)).toBeNull();
    expect(pickerQuery("#log in", 7)).toBeNull();
    expect(pickerQuery("# Title", 7)).toBeNull();
  });
});

const item = (key: string, title: string, repo = "acme/api", updated = "2026-11-01T00:00:00Z") =>
  ({ key, number: Number(key.split("-")[1]), title, repo, updated_at: updated }) as WorkItem;

describe("offers", () => {
  const items = [
    item("PIN-4", "Fix the login", "forgeplane/pinrail"),
    item("API-12", "Log every request"),
    item("API-40", "Login with a passkey"),
    item("API-7", "Rename the table"),
  ];

  test("lists the items of the current repository first, each group by how well they match", () => {
    expect(offers(items, "login", "acme/api").map((o) => o.item.key)).toEqual(["API-40", "PIN-4"]);
    expect(offers(items, "login", "forgeplane/pinrail").map((o) => o.item.key)).toEqual(["PIN-4", "API-40"]);
  });

  test("puts the item whose key or number is typed whole first", () => {
    expect(offers(items, "12", "acme/api")[0].item.key).toBe("API-12");
    expect(offers(items, "pin-4", "acme/api")[0].item.key).toBe("PIN-4");
  });

  test("marks where the key or the title matched", () => {
    const [login] = offers(items, "login", "acme/api");
    expect(login.titleHits).toEqual([0, 1, 2, 3, 4]);
    expect(login.keyHits).toEqual([]);
    expect(offers(items, "api-7", "acme/api")[0].keyHits).toEqual([0, 1, 2, 3, 4]);
  });

  test("lists the done and cancelled items after those still to do", () => {
    const done = { ...item("API-41", "Login by email"), status: "done" } as WorkItem;
    const open = { ...item("API-40", "Login with a passkey"), status: "open" } as WorkItem;
    expect(offers([done, open], "login", "acme/api").map((o) => o.item.key)).toEqual(["API-40", "API-41"]);
    // unless its key is typed whole
    expect(offers([done, open], "api-41", "acme/api")[0].item.key).toBe("API-41");
  });

  test("lists every item, newest first, before anything is typed", () => {
    const newer = item("API-50", "Newer", "acme/api", "2026-11-09T00:00:00Z");
    expect(offers([...items, newer], "", "acme/api")[0].item.key).toBe("API-50");
  });
});

describe("offers, by key and title together", () => {
  const late = item("PIN-133", "Ignore a late plugin view lookup after a review switch", "forgeplane/pinrail");
  const done = { ...late, status: "done" } as WorkItem;
  // an open item whose title has the letters of the query, scattered
  const scattered = {
    ...item("PIN-900", "Install gnome icons, then rerun every lint and test", "forgeplane/pinrail"),
    status: "open",
  } as WorkItem;

  test("a number goes on into the title: the key's digits, then the title's letters", () => {
    const [first] = offers([late, scattered], "133ign", "forgeplane/pinrail");
    expect(first.item.key).toBe("PIN-133");
    expect(first.keyHits).toEqual([4, 5, 6]);
    expect(first.titleHits).toEqual([0, 1, 2]);
  });

  test("words separated by a space each match, in any order", () => {
    expect(offers([late, scattered], "late ignore", "forgeplane/pinrail")[0].item.key).toBe("PIN-133");
    expect(offers([late], "ignore zebra", "forgeplane/pinrail")).toEqual([]);
  });

  test("a close match of a done item ranks above a scattered match of an open one", () => {
    expect(offers([scattered, done], "ignorelat", "forgeplane/pinrail")[0].item.key).toBe("PIN-133");
  });
});

describe("insertKey", () => {
  test("replaces the # and the query with the key and a space", () => {
    expect(insertKey("see #log", 4, 8, "PIN-4")).toEqual({ text: "see PIN-4 ", cursor: 10 });
  });

  test("adds no space before one already there", () => {
    expect(insertKey("see #lo now", 4, 7, "PIN-4")).toEqual({ text: "see PIN-4 now", cursor: 9 });
  });
});
