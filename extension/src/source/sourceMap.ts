// Source maps: where a position in a module a dev server serves, such as
// Vite's compiled src/App.tsx, comes from in the source file.

/** A source map, as version 3 of the format has it. */
export type SourceMap = { sources: string[]; mappings: string };

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** The numbers of one segment of `mappings`, decoded from base64 VLQ. */
function decodeSegment(segment: string): number[] {
  const values: number[] = [];
  let value = 0;
  let shift = 0;
  for (const char of segment) {
    const digit = BASE64.indexOf(char);
    if (digit < 0) return [];
    value += (digit & 31) << shift;
    if (digit & 32) {
      shift += 5;
      continue;
    }
    values.push(value & 1 ? -(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }
  return values;
}

/** Where line `line`, column `column` of the generated code (both counted
 *  from 1) comes from: the nearest mapped position at or before it on that
 *  line, or null when the line has none. */
export function originalPosition(
  map: SourceMap,
  line: number,
  column: number,
): { source: string; line: number; column: number } | null {
  const lines = map.mappings.split(";");
  if (line < 1 || line > lines.length) return null;
  // the source fields carry over from line to line; the column starts again
  let source = 0;
  let sourceLine = 0;
  let sourceColumn = 0;
  let found: { source: string; line: number; column: number } | null = null;
  for (let index = 0; index < line; index++) {
    let generated = 0;
    for (const segment of lines[index].split(",")) {
      if (!segment) continue;
      const fields = decodeSegment(segment);
      if (!fields.length) return null;
      generated += fields[0];
      if (fields.length < 4) continue;
      source += fields[1];
      sourceLine += fields[2];
      sourceColumn += fields[3];
      if (index === line - 1 && generated <= column - 1) {
        found = { source: map.sources[source] ?? "", line: sourceLine + 1, column: sourceColumn + 1 };
      }
    }
  }
  return found;
}

/** The source map of the module at `url`: the map its last
 *  sourceMappingURL comment names, inline or beside it, or null. */
export async function sourceMapOf(url: string): Promise<SourceMap | null> {
  try {
    const code = await (await fetch(url)).text();
    const name = [...code.matchAll(/[#@] sourceMappingURL=(\S+)/g)].pop()?.[1];
    if (!name) return null;
    const inline = /^data:application\/json[^,]*?(;base64)?,(.*)$/.exec(name);
    let text: string;
    if (inline) {
      text = inline[1]
        ? new TextDecoder().decode(Uint8Array.from(atob(inline[2]), (c) => c.charCodeAt(0)))
        : decodeURIComponent(inline[2]);
    } else {
      text = await (await fetch(new URL(name, url))).text();
    }
    const map = JSON.parse(text) as SourceMap;
    return typeof map.mappings === "string" && Array.isArray(map.sources) ? map : null;
  } catch {
    return null;
  }
}
