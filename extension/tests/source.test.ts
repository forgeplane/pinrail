// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { detectFramework, lookupSource, readSource } from "../src/source";

afterEach(() => document.body.replaceChildren());

/** An element in the page, with `props` set on it as a framework would. */
function element(html: string, props: Record<string, unknown> = {}): HTMLElement {
  document.body.innerHTML = html;
  const e = document.body.querySelector("[data-picked]") as HTMLElement;
  Object.assign(e, props);
  return e;
}

describe("readSource", () => {
  it("names React components and the file from React 18's debug source", () => {
    function SaveButton() {}
    function SettingsForm() {}
    const form = { type: SettingsForm, return: null };
    const button = {
      type: SaveButton,
      return: form,
      _debugSource: { fileName: "/app/src/SaveButton.tsx", lineNumber: 12 },
    };
    element('<button data-picked class="save">Save</button>', {
      __reactFiber$abc: { type: "button", return: button },
    });
    expect(readSource("button.save")).toEqual({
      framework: "react",
      names: ["SaveButton", "SettingsForm"],
      file: "/app/src/SaveButton.tsx",
      line: 12,
      column: null,
    });
  });

  it("reads React 19's stack for where the element was created", () => {
    function Header() {}
    const stack = [
      "Error: react-stack-top-frame",
      "    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1:250:30)",
      "    at Header (http://localhost:5173/src/Header.tsx?t=17:8:5)",
    ].join("\n");
    element('<h1 data-picked id="title">Hi</h1>', {
      __reactFiber$xyz: { type: "h1", _debugStack: { stack }, return: { type: Header, return: null } },
    });
    expect(readSource("#title")).toEqual({
      framework: "react",
      names: ["Header"],
      file: "/src/Header.tsx",
      line: 8,
      column: 5,
      module: "http://localhost:5173/src/Header.tsx?t=17",
    });
  });

  it("names a Vue component and its file", () => {
    element('<div><span data-picked class="tag">x</span></div>');
    Object.assign(document.querySelector("div")!, {
      __vueParentComponent: { type: { __name: "TagList", __file: "/app/src/TagList.vue" }, parent: null },
    });
    expect(readSource("span.tag")).toMatchObject({
      framework: "vue",
      names: ["TagList"],
      file: "/app/src/TagList.vue",
    });
  });

  it("gives Svelte's file, line and column", () => {
    element('<p data-picked class="note">x</p>', {
      __svelte_meta: { loc: { file: "src/Note.svelte", line: 3, column: 2 } },
    });
    expect(readSource("p.note")).toEqual({
      framework: "svelte",
      names: [],
      file: "src/Note.svelte",
      line: 3,
      column: 2,
    });
  });

  it("reads Astro's source attributes from the element or an ancestor", () => {
    element(
      '<section data-astro-source-file="/site/src/pages/index.astro" data-astro-source-loc="14:3"><a data-picked id="more">More</a></section>',
    );
    expect(readSource("#more")).toEqual({
      framework: "astro",
      names: [],
      file: "/site/src/pages/index.astro",
      line: 14,
      column: 3,
    });
  });

  it("finds the element through shadow roots", () => {
    document.body.innerHTML = "<user-card></user-card>";
    const shadow = document.querySelector("user-card")!.attachShadow({ mode: "open" });
    shadow.innerHTML = '<button class="follow">Follow</button>';
    Object.assign(shadow.querySelector("button")!, {
      __svelte_meta: { loc: { file: "src/Card.svelte", line: 9, column: 1 } },
    });
    expect(readSource("user-card >>> button.follow")).toMatchObject({ file: "src/Card.svelte", line: 9 });
  });

  it("gives nothing for a page without a framework's marks", () => {
    element('<div data-picked id="plain">x</div>');
    expect(readSource("#plain")).toBeNull();
    expect(readSource("#missing")).toBeNull();
  });

  it("distinguishes invalid selectors, missing elements and match counts", () => {
    document.body.innerHTML = '<button class="item">One</button><button class="item">Two</button>';
    expect(lookupSource("div..foo")).toEqual({ ok: false, error: "invalid" });
    expect(lookupSource("   ")).toEqual({ ok: false, error: "invalid" });
    expect(lookupSource(".missing")).toEqual({ ok: false, error: "not_found" });
    expect(lookupSource("button.item")).toEqual({ ok: true, matches: 2, component: null });
  });

  it("walks ancestor React 19 stacks and shadow selectors without spaces", () => {
    document.body.innerHTML = "<x-panel></x-panel>";
    const shadow = document.querySelector("x-panel")!.attachShadow({ mode: "open" });
    shadow.innerHTML = '<span class="badge">New</span>';
    function Badge() {}
    const stack = ["Error: react-stack-top-frame", "    at Badge (http://localhost:5173/src/Badge.tsx?t=1:21:9)"].join(
      "\n",
    );
    Object.assign(shadow.querySelector("span")!, {
      __reactFiber$1: { type: "span", return: { type: Badge, _debugStack: { stack }, return: null } },
    });
    expect(lookupSource("x-panel>>>span.badge")).toEqual({
      ok: true,
      matches: 1,
      component: {
        framework: "react",
        names: ["Badge"],
        file: "/src/Badge.tsx",
        line: 21,
        column: 9,
        module: "http://localhost:5173/src/Badge.tsx?t=1",
      },
    });
  });
});

describe("Phoenix and LiveView", () => {
  // as LiveView renders a page with debug_heex_annotations on
  const page = `
    <!-- <AppWeb.UserLive.render> lib/app_web/live/user_live.ex:20 (app) -->
    <main>
      <!-- @caller lib/app_web/live/user_live.ex:24 (app) -->
      <!-- <AppWeb.CoreComponents.header> lib/app_web/components/core_components.ex:310 (app) -->
      <header><h1>Users</h1></header>
      <!-- </AppWeb.CoreComponents.header> -->
      <form>
        <!-- @caller lib/app_web/live/user_live.ex:31 (app) -->
        <!-- <AppWeb.CoreComponents.button> lib/app_web/components/core_components.ex:123 (app) -->
        <button class="save"><span data-picked>Save</span></button>
        <!-- </AppWeb.CoreComponents.button> -->
      </form>
    </main>
    <!-- </AppWeb.UserLive.render> -->
    <p class="outside">Outside</p>`;

  it("names the components around an element, nearest first, with the file and line of the nearest and where it is used", () => {
    document.body.innerHTML = page;
    expect(readSource("[data-picked]")).toEqual({
      framework: "phoenix",
      names: ["AppWeb.CoreComponents.button", "AppWeb.UserLive.render"],
      file: "lib/app_web/components/core_components.ex",
      line: 123,
      column: null,
      caller: { file: "lib/app_web/live/user_live.ex", line: 31 },
    });
  });

  it("skips a component that ended before the element", () => {
    document.body.innerHTML = page;
    expect(readSource("form")).toEqual({
      framework: "phoenix",
      names: ["AppWeb.UserLive.render"],
      file: "lib/app_web/live/user_live.ex",
      line: 20,
      column: null,
    });
  });

  it("finds nothing for an element outside every component, or a page without annotations", () => {
    document.body.innerHTML = page;
    expect(readSource("p.outside")).toBeNull();
    document.body.innerHTML = "<main><button class='save'>Save</button></main>";
    expect(readSource("button.save")).toBeNull();
  });
});

describe("Angular", () => {
  /** A component instance as Angular's development build makes one. */
  function component(className: string, filePath: string, lineNumber: number, host: Element) {
    class Instance {
      static ɵcmp = { debugInfo: { className, filePath, lineNumber } };
    }
    return Object.assign(new Instance(), { host });
  }

  afterEach(() => delete (window as unknown as { ng?: unknown }).ng);

  it("names the owning components, nearest first, with the file and line of the nearest", () => {
    document.body.innerHTML =
      '<app-root><main><app-counter><button data-picked class="add">Add</button></app-counter></main></app-root>';
    const app = component("App", "src/app/app.ts", 11, document.querySelector("app-root")!);
    const counter = component("Counter", "src/app/counter.ts", 8, document.querySelector("app-counter")!);
    const owners = new Map<Element, unknown>([
      [document.querySelector("button")!, counter],
      [document.querySelector("app-counter")!, app],
    ]);
    (window as unknown as { ng: unknown }).ng = {
      getComponent: (e: Element) => [app, counter].find((c) => c.host === e) ?? null,
      getOwningComponent: (e: Element) => owners.get(e) ?? null,
      getHostElement: (c: { host: Element }) => c.host,
    };
    expect(readSource("button.add")).toEqual({
      framework: "angular",
      names: ["Counter", "App"],
      file: "src/app/counter.ts",
      line: 8,
      column: null,
    });
    // a component's host element is that component's own
    expect(readSource("app-counter")).toMatchObject({ names: ["Counter", "App"], file: "src/app/counter.ts" });
  });

  it("finds nothing without Angular's debugging API, as in a production build", () => {
    element('<button data-picked class="add">Add</button>', { __ngContext__: 3 });
    expect(readSource("button.add")).toBeNull();
  });
});

describe("Preact", () => {
  it("names the components around an element, with where the element and the nearest component are written", () => {
    document.body.innerHTML = '<div id="app"><main><button data-picked class="add">Add</button></main></div>';
    function Counter() {}
    function App() {}
    const at = (lineNumber: number) => ({ fileName: "/app/src/app.tsx", lineNumber, columnNumber: 5 });
    const button = { type: "button", __e: document.querySelector("button"), __k: [], __source: at(8) };
    const counter = { type: Counter, __k: [button], __source: at(17) };
    const main = { type: "main", __e: document.querySelector("main"), __k: [counter], __source: at(15) };
    const app = { type: App, __k: [main] };
    Object.assign(button, { __: counter });
    Object.assign(counter, { __: main });
    // the node a render starts from is a Fragment, whose name a build shortens
    function $() {}
    const root = { type: $, __k: [app] };
    Object.assign(main, { __: app });
    Object.assign(app, { __: root });
    Object.assign(document.querySelector("#app")!, { __k: root });
    expect(readSource("button.add")).toEqual({
      framework: "preact",
      names: ["Counter", "App"],
      file: "/app/src/app.tsx",
      line: 8,
      column: 5,
      caller: { file: "/app/src/app.tsx", line: 17 },
    });
  });
});

describe("SolidJS", () => {
  afterEach(() => delete (window as unknown as { SolidDevtools$$?: unknown }).SolidDevtools$$);

  it("reads where the element is written from the devtools locator's attribute", () => {
    (window as unknown as { SolidDevtools$$: unknown }).SolidDevtools$$ = {};
    element(
      '<div data-source-loc="src/App.tsx:6:6"><button data-picked class="add" data-source-loc="src/App.tsx:8:8">Add</button></div>',
    );
    expect(readSource("button.add")).toEqual({
      framework: "solid",
      names: [],
      file: "src/App.tsx",
      line: 8,
      column: 8,
    });
  });

  it("names the attribute alone when the page does not say which framework added it", () => {
    element('<span data-picked class="count" data-source-loc="src/Count.tsx:3:4">0</span>');
    expect(readSource("span.count")).toMatchObject({ framework: "attribute", file: "src/Count.tsx", line: 3 });
  });
});

describe("Qwik", () => {
  it("reads where the element is written, and names the component from a handler's symbol", () => {
    element(
      '<div class="counter" data-qwik-inspector="/src/components/counter.tsx:6:5">' +
        '<span class="count" data-qwik-inspector="/src/components/counter.tsx:7:7">0</span>' +
        '<button data-picked class="add" data-qwik-inspector="/src/components/counter.tsx:8:7" ' +
        'on:click="/src/components/counter.tsx_Counter_component_div_button_onClick_Z.js#Counter_component_div_button_onClick_Z[0]">Add</button></div>',
    );
    expect(readSource("button.add")).toEqual({
      framework: "qwik",
      names: ["Counter"],
      file: "/src/components/counter.tsx",
      line: 8,
      column: 7,
    });
    // the handler of another element in the component names it too
    expect(readSource("span.count")).toMatchObject({ framework: "qwik", names: ["Counter"], line: 7 });
    expect(readSource("div.counter")).toMatchObject({ framework: "qwik", names: ["Counter"], line: 6 });
  });
});

describe("Custom elements and Lit", () => {
  it("names the custom elements around an element, across shadow roots, nearest first", () => {
    class ShopApp extends HTMLElement {}
    class AddButton extends HTMLElement {
      // a Lit element keeps its render root, and Lit says its version on the page
      renderRoot = this.shadowRoot;
    }
    customElements.define("shop-app", ShopApp);
    customElements.define("add-button", AddButton);
    (window as unknown as { litElementVersions: string[] }).litElementVersions = ["4.2.2"];
    document.body.innerHTML = "<shop-app></shop-app>";
    const app = document.querySelector("shop-app")!.attachShadow({ mode: "open" });
    app.innerHTML = "<main><add-button></add-button></main>";
    const add = app.querySelector("add-button")!.attachShadow({ mode: "open" });
    add.innerHTML = '<button class="add">Add</button>';
    expect(readSource("shop-app >>> add-button >>> button.add")).toEqual({
      framework: "lit",
      names: ["AddButton", "ShopApp"],
      file: null,
      line: null,
      column: null,
    });
    // a custom element is its own component
    expect(readSource("shop-app >>> add-button")).toMatchObject({ names: ["AddButton", "ShopApp"] });
    expect(readSource("shop-app >>> main")).toMatchObject({ framework: "custom element", names: ["ShopApp"] });
    delete (window as unknown as { litElementVersions?: unknown }).litElementVersions;
  });

  it("finds nothing for an element outside every custom element", () => {
    element('<button data-picked class="plain">Plain</button>');
    expect(readSource("button.plain")).toBeNull();
  });
});

describe("Livewire", () => {
  it("names the Livewire components around an element, nearest first", () => {
    const snapshot = JSON.stringify({ data: {}, memo: { id: "b", name: "cart.counter" } }).replace(/"/g, "&quot;");
    element(
      '<div wire:id="a" wire:name="cart"><div wire:id="b" wire:snapshot="' +
        snapshot +
        '"><button data-picked class="add" wire:click="increment">Add</button></div></div>',
    );
    expect(readSource("button.add")).toEqual({
      framework: "livewire",
      names: ["cart.counter", "cart"],
      file: null,
      line: null,
      column: null,
    });
  });
});

describe("Rails", () => {
  /** A page as Rails renders it with annotate_rendered_view_with_filenames. */
  const page =
    "<!-- BEGIN app/views/pages/index.html.erb\n-->" +
    '<main class="page"><h1 class="title">Title</h1>' +
    "<!-- BEGIN app/views/pages/_intro.html.erb\n-->" +
    '<p class="intro">Intro</p>' +
    "<!-- END app/views/pages/_intro.html.erb -->" +
    "<!-- BEGIN app/components/counter_component.html.erb\n-->" +
    '<div class="counter"><button class="add">Add</button></div>' +
    "<!-- END app/components/counter_component.html.erb -->" +
    "</main><!-- END app/views/pages/index.html.erb -->";

  it("names the templates and components around an element, nearest first, with the file of the nearest", () => {
    document.body.innerHTML = page;
    expect(readSource("button.add")).toEqual({
      framework: "rails",
      names: ["CounterComponent", "pages/index"],
      file: "app/components/counter_component.html.erb",
      line: null,
      column: null,
    });
    expect(readSource("p.intro")).toMatchObject({ names: ["pages/_intro", "pages/index"] });
    // a partial that ended before the element is not around it
    expect(readSource("h1.title")).toMatchObject({ names: ["pages/index"], file: "app/views/pages/index.html.erb" });
  });

  it("names a partial once when a swap put a new copy inside the old comments", () => {
    const partial = "app/views/pages/_counter.html.erb";
    document.body.innerHTML =
      `<!-- BEGIN ${partial} --><!-- BEGIN ${partial} -->` +
      `<div class="counter"><button class="add">Add</button></div><!-- END ${partial} --><!-- END ${partial} -->`;
    expect(readSource("button.add")).toMatchObject({ names: ["pages/_counter"] });
  });

  it("keeps each level of a partial that renders itself", () => {
    const partial = "app/views/comments/_comment.html.erb";
    document.body.innerHTML =
      `<!-- BEGIN ${partial} --><div class="comment">Parent` +
      `<!-- BEGIN ${partial} --><div class="comment"><button class="reply">Reply</button></div><!-- END ${partial} -->` +
      `</div><!-- END ${partial} -->`;
    expect(readSource("button.reply")).toMatchObject({ names: ["comments/_comment", "comments/_comment"] });
  });

  it("reads the same comments from another server's templates", () => {
    document.body.innerHTML =
      '<!-- BEGIN shop/templates/shop/_counter.html --><div class="counter"><button class="add">Add</button></div><!-- END shop/templates/shop/_counter.html -->';
    expect(readSource("button.add")).toEqual({
      framework: "template",
      names: ["shop/_counter"],
      file: "shop/templates/shop/_counter.html",
      line: null,
      column: null,
    });
  });
});

describe("detectFramework", () => {
  it("names the framework of the first element a detector knows, past plain elements", () => {
    function Card() {}
    document.body.innerHTML = '<header><a href="/">Home</a></header><main><div class="card">Card</div></main>';
    Object.assign(document.querySelector(".card")!, {
      __reactFiber$x: { type: "div", return: { type: Card, return: null } },
    });
    expect(detectFramework()).toBe("react");
  });

  it("finds a server's template comments", () => {
    document.body.innerHTML =
      "<!-- BEGIN app/views/pages/index.html.erb --><main><p>Hi</p></main><!-- END app/views/pages/index.html.erb -->";
    expect(detectFramework()).toBe("rails");
  });

  it("names nothing for a custom element or a data-source attribute alone, which say no framework", () => {
    customElements.define("x-detect-widget", class XDetectWidget extends HTMLElement {});
    document.body.innerHTML = '<x-detect-widget></x-detect-widget><p data-source="src/a.html:1">A</p>';
    expect(detectFramework()).toBeNull();
  });
});
