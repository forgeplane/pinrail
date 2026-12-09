import { describe, expect, it } from "vitest";
import { axOutline, outline, type AxNode, type DomNode } from "../src/shared/outline";

const el = (
  name: string,
  attributes: string[] = [],
  children: DomNode[] = [],
  more: Partial<DomNode> = {},
): DomNode => ({
  nodeType: 1,
  nodeName: name.toUpperCase(),
  localName: name,
  attributes,
  children,
  childNodeCount: children.length,
  ...more,
});
const text = (value: string): DomNode => ({ nodeType: 3, nodeName: "#text", nodeValue: value });

describe("outline", () => {
  it("reads inline elements as part of their line of text", () => {
    const line = el(
      "p",
      ["class", "note"],
      [
        text("The banner should use "),
        el("code", [], [text("--brand")]),
        text(" from "),
        el("a", ["href", "/theme"], [text("the theme")]),
        text(", but shows "),
        el("strong", [], [text("orange")]),
        text("."),
        el("div", [], [text("Details")]),
      ],
    );
    expect(outline(line).root).toEqual({
      tag: "p",
      classes: ["note"],
      text: "The banner should use --brand from the theme, but shows orange.",
      children: [
        { tag: "a", attributes: { href: "/theme" }, text: "the theme" },
        { tag: "div", text: "Details" },
      ],
    });
  });

  it("keeps what tells an element apart, and its own text", () => {
    const form = el(
      "form",
      ["class", "cart  wide", "aria-label", "Cart", "style", "color: red", "data-reactid", "9"],
      [
        el("label", ["for", "coupon"], [text("  Coupon\n")]),
        el("input", ["id", "coupon", "type", "text", "disabled", ""]),
        { nodeType: 8, nodeName: "#comment", nodeValue: "a comment" },
        el("button", ["class", "checkout"], [text("Check"), el("b", [], [text("out")]), text(" now")]),
      ],
    );
    expect(outline(form)).toEqual({
      nodes: 4,
      cut: false,
      deeper: [],
      root: {
        tag: "form",
        classes: ["cart", "wide"],
        attributes: { "aria-label": "Cart" },
        children: [
          { tag: "label", attributes: { for: "coupon" }, text: "Coupon" },
          { tag: "input", id: "coupon", attributes: { type: "text", disabled: "" } },
          { tag: "button", classes: ["checkout"], text: "Checkout now" },
        ],
      },
    });
  });

  it("says where the browser's description stopped, and how to go deeper", () => {
    const list = el("ul", ["class", "items"], undefined, { children: undefined, childNodeCount: 12 });
    const outlined = outline(
      el("main", ["id", "app"], [list, el("style", [], [text(".a{}")]), el("svg", [], [el("path")])]),
    );
    expect(outlined.root.children).toEqual([
      { tag: "ul", classes: ["items"], more: 12 },
      { tag: "style", text: ".a{}" },
      { tag: "svg", more: 1 },
    ]);
    expect(outlined.deeper).toEqual(["ul.items"]);
  });

  it("goes into a shadow root and a frame's document, and not into the browser's own insides", () => {
    const host = el("cart-total", [], [], {
      shadowRoots: [
        {
          nodeType: 11,
          nodeName: "#document-fragment",
          shadowRootType: "open",
          children: [el("span", [], [text("12")])],
        },
      ],
    });
    const input = el("input", [], [], {
      shadowRoots: [
        { nodeType: 11, nodeName: "#document-fragment", shadowRootType: "user-agent", children: [el("div")] },
      ],
    });
    const frame = el("iframe", ["src", "/pay"], [], {
      contentDocument: { nodeType: 9, nodeName: "#document", children: [el("html", [], [el("body")])] },
    });
    expect(outline(el("div", [], [host, input, frame])).root.children).toEqual([
      { tag: "cart-total", children: [{ tag: "#shadow-root", text: "12" }] },
      { tag: "input" },
      {
        tag: "iframe",
        attributes: { src: "/pay" },
        children: [{ tag: "#document", children: [{ tag: "html", children: [{ tag: "body" }] }] }],
      },
    ]);
  });

  it("stops at the limit, and counts what it left out", () => {
    const rows = Array.from({ length: 30 }, (_, i) => el("li", ["id", `row-${i}`]));
    const outlined = outline(el("ul", ["id", "rows"], rows), 10);
    expect(outlined.nodes).toBe(10);
    expect(outlined.cut).toBe(true);
    expect(outlined.root.children).toHaveLength(9);
    expect(outlined.root.more).toBe(21);
    expect(outlined.deeper).toEqual(["ul#rows"]);
  });
});

describe("axOutline", () => {
  const ax = (
    nodeId: string,
    role: string,
    name: string,
    childIds: string[] = [],
    more: Partial<AxNode> = {},
  ): AxNode => ({
    nodeId,
    role: { value: role },
    name: { value: name },
    childIds,
    ...more,
  });
  const tree: AxNode[] = [
    ax("1", "RootWebArea", "Shop", ["2", "6"]),
    ax("2", "form", "Cart", ["3", "4"], { backendDOMNodeId: 20 }),
    ax("3", "generic", "", ["5"]),
    ax("4", "button", "Check out", ["7"], { properties: [{ name: "focused", value: { value: true } }] }),
    ax("5", "textbox", "Coupon", [], {
      value: { value: "SAVE10" },
      properties: [
        { name: "required", value: { value: true } },
        { name: "invalid", value: { value: "false" } },
      ],
    }),
    ax("6", "link", "Another site"),
    ax("7", "StaticText", "Check out"),
  ];

  it("outlines the tree under an element, without what assistive technology skips", () => {
    expect(axOutline(tree, 20)).toEqual({
      nodes: 3,
      cut: false,
      roots: [
        {
          role: "form",
          name: "Cart",
          children: [
            { role: "textbox", name: "Coupon", value: "SAVE10", states: ["required"] },
            { role: "button", name: "Check out", states: ["focused"] },
          ],
        },
      ],
    });
  });

  it("outlines the whole page without an element", () => {
    const whole = axOutline(tree);
    expect(whole.roots[0]).toMatchObject({ role: "RootWebArea", name: "Shop" });
    expect(whole.roots[0].children?.map((child) => child.role)).toEqual(["form", "link"]);
  });
});
