// What only the browser's debugger can tell about where an element comes
// from: where its component's function is defined, when the framework
// records no file, and where its event listeners are, on a page without
// component metadata. Used in full capture, where the debugger is
// attached, or when the agent asks for it with --debugger.

import { originalPosition, sourceMapOf } from "../source/sourceMap";
import { DEBUGGER_KEY, type Source } from "../source/types";
import type { Params, Target } from "./debuggee";

/** An event listener of the element, and where its function is. */
export type Listener = { type: string; file: string; line: number; column: number };

/** The most listeners the result lists. */
const MAX_LISTENERS = 10;

type Place = { file: string; line: number; column: number };

/** Where a position in a script is, in its source file when the script has
 *  a source map. `line` and `column` count from 0, as the debugger's do. */
async function placeOf(url: string | undefined, line: number, column: number): Promise<Place | null> {
  if (!url || !/^https?:/.test(url)) return null;
  const mapped = await sourceMapOf(url).then((map) => (map ? originalPosition(map, line + 1, column + 1) : null));
  const file = decodeURIComponent(new URL(url).pathname).replace(/^\/@fs/, "");
  return mapped ? { file, line: mapped.line, column: mapped.column } : { file, line: line + 1, column: column + 1 };
}

/** The object source.js installed for the debugger: what `call` returns for `selector`. */
async function evaluate(target: Target, call: "elementFor" | "componentFunction", selector: string) {
  const answer = await target.send("Runtime.evaluate", {
    expression: `globalThis[Symbol.for(${JSON.stringify(DEBUGGER_KEY)})]?.${call}(${JSON.stringify(selector)})`,
    objectGroup: "pinrail",
  });
  return (answer.result as Params | undefined)?.objectId as string | undefined;
}

/** Adds what the debugger knows to the source of the element `selector`
 *  names: the file and line where its component is defined, and the event
 *  listeners of an element whose source has no file. */
export async function debuggerSource(
  target: Target,
  selector: string,
  component: Source | null,
): Promise<{ component: Source | null; listeners: Listener[] }> {
  // the debugger names each script by an id; enabling it lists them
  const scripts = new Map<string, string>();
  const parsed = await target.collect("Debugger.scriptParsed", () => target.send("Debugger.enable"));
  for (const script of parsed) scripts.set(String(script.scriptId), String(script.url ?? ""));
  try {
    if (component && !component.file) {
      const fn = await evaluate(target, "componentFunction", selector);
      if (fn) {
        const { internalProperties = [] } = await target.send("Runtime.getProperties", { objectId: fn });
        const location = (internalProperties as Params[]).find((p) => p.name === "[[FunctionLocation]]")?.value?.value;
        const place = location
          ? await placeOf(scripts.get(String(location.scriptId)), location.lineNumber, location.columnNumber)
          : null;
        if (place) component = { ...component, ...place };
      }
    }
    const listeners: Listener[] = [];
    if (!component?.file) {
      const element = await evaluate(target, "elementFor", selector);
      const found = element ? await target.send("DOMDebugger.getEventListeners", { objectId: element }) : {};
      for (const l of (found.listeners as Params[] | undefined) ?? []) {
        if (listeners.length >= MAX_LISTENERS) break;
        const place = await placeOf(scripts.get(String(l.scriptId)), l.lineNumber, l.columnNumber);
        if (!place) continue;
        const listener = { type: String(l.type), ...place };
        if (!listeners.some((o) => o.type === listener.type && o.file === listener.file && o.line === listener.line))
          listeners.push(listener);
      }
    }
    return { component, listeners };
  } finally {
    void target.send("Debugger.disable").catch(() => {});
  }
}
