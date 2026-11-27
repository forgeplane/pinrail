// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { elementPick, regionPick } from "../src/picker/pick";

const here = { url: "http://localhost:5173/settings", title: "Settings" };

/** Gives an element a place on the page, which jsdom does not lay out. */
function place(element: Element, x: number, y: number, width: number, height: number) {
  element.getBoundingClientRect = () => new DOMRect(x, y, width, height);
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("elementPick", () => {
  it("records the element's names, markup and place", () => {
    document.body.innerHTML = `<form class="settings"><button id="save" class="save primary" type="submit" data-state="idle" style="display: inline-block; opacity: 0.5">  Save\n  changes </button></form>`;
    const button = document.querySelector("button")!;
    place(button, 820, 140, 120, 32);

    const pick = elementPick(button, here);
    expect(pick).toMatchObject({
      kind: "element",
      selector: "#save",
      tag: "button",
      id: "save",
      classes: ["save", "primary"],
      attributes: { type: "submit", "data-state": "idle" },
      text: "Save changes",
      role: "button",
      name: "Save changes",
      rect: { x: 820, y: 140, width: 120, height: 32 },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      device_pixel_ratio: window.devicePixelRatio,
      scroll: { x: 0, y: 0 },
      page: here,
    });
    expect(pick.html).toBe(button.outerHTML);
    expect(pick.styles).toMatchObject({ display: "inline-block", opacity: "0.5" });
    expect(pick.attributes).not.toHaveProperty("id");
    expect(pick.attributes).not.toHaveProperty("class");
    expect(pick).not.toHaveProperty("frame");
  });

  it("records the iframe that holds the element", () => {
    document.body.innerHTML = `<p>Text</p>`;
    const frame = { selector: "iframe.preview", url: "http://localhost:5173/preview" };
    expect(elementPick(document.querySelector("p")!, here, frame).frame).toEqual(frame);
  });

  it("keeps at most 20 attributes, and cuts values and text at 200 characters", () => {
    const attributes = Array.from({ length: 25 }, (_, index) => `data-a${index}="${index}"`).join(" ");
    document.body.innerHTML = `<p ${attributes} title="${"t".repeat(300)}">${"word ".repeat(100)}</p>`;
    const pick = elementPick(document.querySelector("p")!, here);
    expect(Object.keys(pick.attributes)).toHaveLength(20);
    expect(pick.text).toHaveLength(200);
    expect(pick.text.endsWith("…")).toBe(true);

    document.body.innerHTML = `<p title="${"t".repeat(300)}">Text</p>`;
    const title = elementPick(document.querySelector("p")!, here).attributes.title;
    expect(title).toHaveLength(200);
    expect(title.endsWith("…")).toBe(true);
  });

  it("elides the deepest children first to keep the HTML within 2 KB", () => {
    const rows = Array.from(
      { length: 6 },
      (_, index) => `<li class="row"><p><b>${"x".repeat(400)}</b> ${index}</p></li>`,
    );
    document.body.innerHTML = `<ul class="rows">${rows.join("")}</ul>`;
    const { html } = elementPick(document.querySelector("ul")!, here);
    expect(html.length).toBeLessThanOrEqual(2048);
    expect(html.startsWith(`<ul class="rows"><li class="row"><p><b>…</b> 0</p></li>`)).toBe(true);
    expect(html.endsWith(`<li class="row"><p><b>…</b> 5</p></li></ul>`)).toBe(true);
  });

  it("cuts the HTML of an element whose own tag is past 2 KB", () => {
    document.body.innerHTML = `<p data-long="${"x".repeat(3000)}">Text</p>`;
    const { html } = elementPick(document.querySelector("p")!, here);
    expect(html).toHaveLength(2048);
  });

  it("gives the roles that elements have by themselves, and the role attribute first", () => {
    document.body.innerHTML = `
      <a href="/home">Home</a><a>Anchor</a><input type="checkbox"><input><select></select>
      <h2>Title</h2><nav></nav><div role="tablist"></div><div></div><img alt="">`;
    const roles = Array.from(document.body.children).map((element) => elementPick(element, here).role);
    expect(roles).toEqual([
      "link",
      null,
      "checkbox",
      "textbox",
      "combobox",
      "heading",
      "navigation",
      "tablist",
      null,
      "presentation",
    ]);
  });

  it("names an element by its label, its ARIA attributes or its text", () => {
    document.body.innerHTML = `
      <span id="hint">Search the docs</span>
      <input id="q" aria-labelledby="hint" aria-label="Ignored">
      <button aria-label="Close dialog">×</button>
      <label for="email">Email address</label><input id="email">
      <label>Remember me <input type="checkbox" id="remember"></label>
      <img id="logo" alt="Pinrail logo">
      <input id="go" type="submit" value="Go">
      <input id="city" placeholder="City">
      <div id="plain">Plain text</div>`;
    const name = (selector: string) => elementPick(document.querySelector(selector)!, here).name;
    expect(name("#q")).toBe("Search the docs");
    expect(name("button")).toBe("Close dialog");
    expect(name("#email")).toBe("Email address");
    expect(name("#remember")).toBe("Remember me");
    expect(name("#logo")).toBe("Pinrail logo");
    expect(name("#go")).toBe("Go");
    expect(name("#city")).toBe("City");
    expect(name("#plain")).toBeNull();
  });
});

describe("regionPick", () => {
  /** A toolbar with a search field and filters, and a list of eight rows under it. */
  function layout() {
    document.body.innerHTML = `
      <header class="toolbar"><input class="search"><div class="filters"><button class="all">All</button></div></header>
      <ul class="rows">${Array.from({ length: 8 }, (_, index) => `<li data-testid="row-${index}">Row</li>`).join("")}</ul>`;
    place(document.body, 0, 0, 1000, 600);
    place(document.querySelector(".toolbar")!, 0, 0, 1000, 60);
    place(document.querySelector(".search")!, 20, 10, 300, 40);
    place(document.querySelector(".filters")!, 340, 10, 200, 40);
    place(document.querySelector(".all")!, 350, 15, 60, 30);
    place(document.querySelector(".rows")!, 0, 60, 1000, 400);
    document.querySelectorAll("li").forEach((row, index) => place(row, 0, 60 + index * 50, 1000, 50));
  }

  it("records the elements that the rectangle mostly covers, the outermost only", () => {
    layout();
    const pick = regionPick(document, { x: 10, y: 5, width: 540, height: 50 }, here);
    expect(pick.kind).toBe("region");
    expect(pick.rect).toEqual({ x: 10, y: 5, width: 540, height: 50 });
    // the button is inside the filters, which stand for it
    expect(pick.elements).toEqual([
      { selector: "input.search", tag: "input", id: null, classes: ["search"] },
      { selector: "div.filters", tag: "div", id: null, classes: ["filters"] },
    ]);
    expect(pick.page).toEqual(here);
  });

  it("leaves out an element that the rectangle covers by less than half", () => {
    layout();
    // all of the search field, and 80 of the filters' 200 pixels
    const pick = regionPick(document, { x: 0, y: 0, width: 420, height: 60 }, here);
    expect(pick.elements.map((element) => element.selector)).toEqual(["input.search", "button.all"]);
  });

  it("records at most five elements", () => {
    layout();
    // rows 1 to 7 by more than half, and less than half of the list
    const pick = regionPick(document, { x: 0, y: 110, width: 550, height: 350 }, here);
    expect(pick.elements.map((element) => element.selector)).toEqual(
      [1, 2, 3, 4, 5].map((row) => `[data-testid="row-${row}"]`),
    );
  });

  it("records a covered element in place of its children", () => {
    layout();
    const pick = regionPick(document, { x: 0, y: 60, width: 600, height: 400 }, here);
    expect(pick.elements.map((element) => element.selector)).toEqual(["ul.rows"]);
  });

  it("records no elements for a rectangle over empty space", () => {
    layout();
    expect(regionPick(document, { x: 600, y: 400, width: 100, height: 100 }, here).elements).toEqual([]);
  });

  it("reaches into open shadow roots, and skips the elements it is told to ignore", () => {
    document.body.innerHTML = `<user-card></user-card><div class="overlay"></div>`;
    const card = document.querySelector("user-card")!;
    card.attachShadow({ mode: "open" }).innerHTML = `<img class="avatar"><p class="bio">Bio</p>`;
    place(card, 0, 0, 400, 400);
    place(card.shadowRoot!.querySelector(".avatar")!, 10, 10, 80, 80);
    place(card.shadowRoot!.querySelector(".bio")!, 10, 200, 380, 100);
    const overlay = document.querySelector(".overlay")!;
    place(overlay, 0, 0, 100, 100);

    const pick = regionPick(
      document,
      { x: 0, y: 0, width: 100, height: 100 },
      here,
      undefined,
      (element) => element === overlay,
    );
    expect(pick.elements.map((element) => element.selector)).toEqual(["user-card >>> img.avatar"]);
  });
});
