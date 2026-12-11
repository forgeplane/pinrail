// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { lookupSourceMapped } from "../src/source";
import { originalPosition } from "../src/source/sourceMap";

/** The source map Vite served for a React app's src/App.tsx, without its sourcesContent. */
const viteMap = {
  mappings:
    "AAAA,SAAS,gBAAgB;;;;AAEzB,SAAS,UAAU;;CACjB,MAAM,CAAC,OAAO,YAAY,SAAS,CAAC;CACpC,OACE,wBAAC,OAAD;EAAK,WAAU;YAAf,CACE,wBAAC,QAAD;GAAM,WAAU;aAAS;EAAY;;;;YACrC,wBAAC,UAAD;GAAQ,WAAU;GAAY,eAAe,SAAS,QAAQ,CAAC;aAAG;EAAe;;;;UAC9E;;;;;;AAET;AARA,0CAQA;;AAEA,eAAe,SAAS,MAAM;CAC5B,OACE,wBAAC,QAAD;EAAM,WAAU;YAAhB,CACE,wBAAC,MAAD;GAAI,WAAU;aAAQ;EAAgB;;;;YACtC,wBAAC,SAAD,CAAU;;;;UACN;;;;;;AAEV",
  names: [],
  sources: ["App.tsx"],
  version: 3,
};

describe("originalPosition", () => {
  it("maps a position in the module Vite serves back to the source file", () => {
    expect(originalPosition(viteMap, 17, 29)).toEqual({ source: "App.tsx", line: 8, column: 7 });
    expect(originalPosition(viteMap, 37, 30)).toEqual({ source: "App.tsx", line: 16, column: 7 });
  });

  it("finds nothing for a line the map leaves out", () => {
    expect(originalPosition(viteMap, 9999, 1)).toBeNull();
  });
});

describe("lookupSourceMapped", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("gives a React 19 element's line in the source file, from the module's inline source map", async () => {
    const module = "const x = 1;\n//# sourceMappingURL=data:application/json;base64," + btoa(JSON.stringify(viteMap));
    const fetched: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      fetched.push(url);
      return new Response(module);
    });
    function Counter() {}
    const stack = [
      "Error: react-stack-top-frame",
      "    at exports.jsxDEV (http://localhost:4310/node_modules/.vite/deps/react_jsx-dev-runtime.js:225:30)",
      "    at Counter (http://localhost:4310/src/App.tsx?t=1700000000:17:29)",
    ].join("\n");
    document.body.innerHTML = '<button class="add">Add</button>';
    Object.assign(document.querySelector("button")!, {
      __reactFiber$x: { type: "button", _debugStack: { stack }, return: { type: Counter, return: null } },
    });
    expect(await lookupSourceMapped("button.add")).toEqual({
      ok: true,
      matches: 1,
      component: { framework: "react", names: ["Counter"], file: "/src/App.tsx", line: 8, column: 7 },
    });
    expect(fetched).toEqual(["http://localhost:4310/src/App.tsx?t=1700000000"]);
  });

  it("keeps the module's position when the module has no source map", async () => {
    vi.stubGlobal("fetch", async () => new Response("const x = 1;"));
    function Counter() {}
    const stack = "Error: react-stack-top-frame\n    at Counter (http://localhost:4310/src/App.tsx:17:29)";
    document.body.innerHTML = '<button class="add">Add</button>';
    Object.assign(document.querySelector("button")!, {
      __reactFiber$x: { type: "button", _debugStack: { stack }, return: { type: Counter, return: null } },
    });
    expect(await lookupSourceMapped("button.add")).toMatchObject({
      component: { file: "/src/App.tsx", line: 17, column: 29 },
    });
  });
});
