// The query each main page was last left with, such as the Work items
// page's filters and the item open in its side panel, so that its sidebar
// link and its shortcut bring the person back to the page as they left it.
// Each workspace keeps its own. The inbox's tab is not kept: Inbox opens on
// its own tab. Each page's scroll position is kept too, by its address, and
// the page each workspace was last left on, whichever it is.

/** The pages whose query is kept, by path. */
const PAGES = ["/", "/sessions", "/items"];
/** What a page's query keeps of the address. */
const DROPPED: Record<string, string[]> = {
  "/": ["tab"],
};

const remembered = new Map<string, string>();
const scrolls = new Map<string, number>();
/** An address in the app, with its query. */
export type Address = { pathname: string; search: string };
/** the page each workspace was left on, by its id */
const left = new Map<string, Address>();
// the workspace whose queries are kept and given, or "all"
let workspace = "all";

/** Keeps and gives the queries of `id`'s workspace from now on, or those of
 *  All workspaces with "all". */
export function rememberFor(id: string) {
  workspace = id;
}

/** The workspace whose queries are kept and given now. */
export const rememberedWorkspace = () => workspace;

/** Keeps the page the workspace is left on, or forgets it with null. */
export function rememberLeft(at: Address | null) {
  if (at) left.set(workspace, at);
  else left.delete(workspace);
}

/** The page the workspace was last left on. */
export const pageLeft = (): Address | undefined => left.get(workspace);

const key = (pathname: string) => `${workspace} ${pathname}`;

/** Whether a page's query is kept. */
export const isMainPage = (pathname: string) => PAGES.includes(pathname);

/** Keeps the query of a main page the person is on. */
export function rememberPage(pathname: string, search: string) {
  if (!PAGES.includes(pathname)) return;
  const params = new URLSearchParams(search);
  for (const dropped of DROPPED[pathname] ?? []) params.delete(dropped);
  const kept = params.toString();
  if (kept) remembered.set(key(pathname), `?${kept}`);
  else remembered.delete(key(pathname));
}

/** Where a main page's link and shortcut go: the page with its last query. */
export function pageLink(pathname: string): Address {
  return { pathname, search: remembered.get(key(pathname)) ?? "" };
}

/** Keeps how far a main page's list is scrolled, at the address it is on. */
export function rememberScroll(pathname: string, search: string, top: number) {
  if (!PAGES.includes(pathname)) return;
  scrolls.set(key(pathname) + search, top);
}

/** How far a main page's list was scrolled at this address, if it was. */
export function rememberedScroll(pathname: string, search: string): number | undefined {
  return scrolls.get(key(pathname) + search);
}

/** Forgets every page, for a test that starts afresh. */
export function forgetPages() {
  remembered.clear();
  scrolls.clear();
  left.clear();
  workspace = "all";
}
