// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { isHandWritten, selectorFor } from "../src/picker/selector";

/** Sets the page's body, and returns the element marked with `data-pick`. */
function page(html: string): Element {
  document.body.innerHTML = html;
  const picked = document.querySelector("[data-pick]")!;
  picked.removeAttribute("data-pick");
  return picked;
}

/** The element's selector, checked to match that element alone. */
function selectorOf(element: Element): string {
  const selector = selectorFor(element);
  expect(Array.from(document.querySelectorAll(selector))).toEqual([element]);
  return selector;
}

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("isHandWritten", () => {
  it("takes names that a person writes", () => {
    for (const name of ["save", "main-nav", "card__title", "btn--primary", "col2", "h1", "userMenu", "step-2"]) {
      expect(isHandWritten(name), name).toBe(true);
    }
  });

  it("refuses ids that frameworks generate", () => {
    for (const name of [":r1:", "«r2»", "radix-12", "headlessui-menu-button-3", "react-aria-7", "ember42", "mui-4"]) {
      expect(isHandWritten(name), name).toBe(false);
    }
  });

  it("refuses hashes and long digit runs", () => {
    for (const name of [
      "css-1x2y3z",
      "svelte-1tjks9x",
      "sc-bdVaJa",
      "item-20481",
      "a1b2c3d4",
      "jss14",
      "Nav_a__3fK2a",
    ]) {
      expect(isHandWritten(name), name).toBe(false);
    }
  });

  it("refuses utility classes with variants and arbitrary values", () => {
    for (const name of ["md:flex", "w-[32px]", "w-1/2", "p-0.5", "!mt-0"]) {
      expect(isHandWritten(name), name).toBe(false);
    }
  });
});

describe("selectorFor", () => {
  it("prefers a test attribute to an id and classes", () => {
    const element = page(`<button data-pick id="save" class="primary" data-testid="save-settings">Save</button>`);
    expect(selectorOf(element)).toBe(`[data-testid="save-settings"]`);
  });

  it("takes each of the test attributes", () => {
    for (const attribute of ["data-test", "data-cy", "data-qa"]) {
      const element = page(`<p ${attribute}="intro" data-pick>One</p><p>Two</p>`);
      expect(selectorOf(element)).toBe(`[${attribute}="intro"]`);
    }
  });

  it("escapes quotes in a test attribute's value", () => {
    const element = page(`<p data-pick data-testid='say "hi"'>One</p><p>Two</p>`);
    expect(selectorOf(element)).toBe(`[data-testid="say \\"hi\\""]`);
  });

  it("uses an id that a person wrote", () => {
    const element = page(`<div><input data-pick id="email" class="field"></div><input class="field">`);
    expect(selectorOf(element)).toBe("#email");
  });

  it("skips a generated id for the tag and class", () => {
    const element = page(`<div id=":r1:" class="menu" data-pick></div><div id=":r2:" class="tooltip"></div>`);
    expect(selectorOf(element)).toBe("div.menu");
  });

  it("skips generated classes", () => {
    const element = page(
      `<button data-pick class="css-1x2y3z sc-bdVaJa save">Save</button><button class="css-9k8j7h cancel">No</button>`,
    );
    expect(selectorOf(element)).toBe("button.save");
  });

  it("adds a second class when the first is shared", () => {
    const element = page(`<a class="tab">One</a><a data-pick class="tab active">Two</a>`);
    expect(selectorOf(element)).toBe("a.tab.active");
  });

  it("reduces a CSS module's class to the part before the hash", () => {
    const next = page(`<div data-pick class="Card_header__3fK2a"></div><div class="Card_body__9xQ1z"></div>`);
    expect(selectorOf(next)).toBe(`div[class*="Card_header__"]`);
    const vite = page(`<div data-pick class="_header_1k3j2_12"></div><div class="_body_1k3j2_20"></div>`);
    expect(selectorOf(vite)).toBe(`div[class*="_header_"]`);
  });

  it("leaves the utility classes out of a long list of them", () => {
    const element = page(
      `<button data-pick class="flex items-center px-4 py-2 md:w-1/2 text-sm bg-blue-600 submit">Go</button>
       <button class="flex items-center px-4 py-2 text-sm bg-gray-200">Back</button>`,
    );
    expect(selectorOf(element)).toBe("button.submit");
  });

  it("uses the tag alone when the page has one such element", () => {
    const element = page(`<main data-pick><p>One</p></main>`);
    expect(selectorOf(element)).toBe("main");
  });

  it("scopes a duplicate under the nearest ancestor that tells it apart", () => {
    const element = page(
      `<form class="settings"><div class="actions"><button data-pick class="save">Save</button></div></form>
       <form class="profile"><div class="actions"><button class="save">Save</button></div></form>`,
    );
    expect(selectorOf(element)).toBe("form.settings button.save");
  });

  it("joins a parent with a child combinator", () => {
    const element = page(
      `<ul id="files"><li data-pick class="row">One</li></ul>
       <ul id="folders"><li class="row">Two</li></ul>`,
    );
    expect(selectorOf(element)).toBe("#files > li.row");
  });

  it("tells elements with the same test attribute apart by their ancestors", () => {
    const element = page(
      `<section data-testid="inbox"><button data-testid="more">More</button></section>
       <section data-testid="archive"><button data-pick data-testid="more">More</button></section>`,
    );
    expect(selectorOf(element)).toBe(`[data-testid="archive"] > [data-testid="more"]`);
  });

  it("falls back to nth-of-type among siblings that look the same", () => {
    const element = page(`<ul id="files"><li>One</li><li data-pick>Two</li><li>Three</li></ul>`);
    expect(selectorOf(element)).toBe("#files > li:nth-of-type(2)");
  });

  it("counts only siblings of the same tag for nth-of-type", () => {
    const element = page(`<div id="box"><p>One</p><span>Two</span><p data-pick>Three</p></div>`);
    expect(selectorOf(element)).toBe("#box > p:nth-of-type(2)");
  });

  it("builds a path of positions when no ancestor has a name", () => {
    const element = page(
      `<div><div><span>One</span><span>Two</span></div><div><span>Three</span><span data-pick>Four</span></div></div>`,
    );
    expect(selectorOf(element)).toBe("div:nth-of-type(2) > span:nth-of-type(2)");
  });

  it("gives one selector for each shadow root, from the document inwards", () => {
    document.body.innerHTML = `<user-card id="first"></user-card><user-card class="second"></user-card>`;
    const [first, second] = Array.from(document.querySelectorAll("user-card"));
    for (const host of [first, second]) {
      host.attachShadow({ mode: "open" }).innerHTML =
        `<div class="name"><inner-badge></inner-badge></div><button>Follow</button>`;
    }
    const name = second.shadowRoot!.querySelector(".name")!;
    expect(selectorFor(name)).toBe("user-card.second >>> div.name");

    const badge = name.querySelector("inner-badge")!;
    badge.attachShadow({ mode: "open" }).innerHTML = `<span>New</span><span>Pro</span>`;
    const pro = badge.shadowRoot!.querySelectorAll("span")[1];
    expect(selectorFor(pro)).toBe("user-card.second >>> inner-badge >>> span:nth-of-type(2)");
    expect(selectorFor(first.shadowRoot!.querySelector("button")!)).toBe("#first >>> button");
  });
});
