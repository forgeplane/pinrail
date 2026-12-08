import { describe, expect, it } from "vitest";
import {
  analyzeStyles,
  extractStyles,
  referencedVars,
  ruleSource,
  sheetOwnerFromNode,
  type CssRule,
  type CssStyle,
  type MatchedStyles,
  type SheetHeader,
  type SheetOwner,
} from "../src/shared/styles";

const cssStyle = (entries: Record<string, string>, important: string[] = []): CssStyle => ({
  cssProperties: Object.entries(entries).map(([name, value]) => ({
    name,
    value,
    text: `${name}: ${value};`,
    important: important.includes(name),
  })),
});

const rule = (
  selector: string,
  entries: Record<string, string>,
  styleSheetId = "s1",
  startLine = 0,
  origin = "regular",
): { rule: CssRule } => ({
  rule: {
    origin,
    styleSheetId,
    selectorList: { text: selector, range: { startLine } },
    style: cssStyle(entries),
  },
});

const computedList = (entries: Record<string, string>) =>
  Object.entries(entries).map(([name, value]) => ({ name, value }));

describe("referencedVars", () => {
  it("extracts custom property names including nested fallbacks", () => {
    expect(referencedVars(["1px solid var(--border, var( --fallback-border ))", "var(--brand)"])).toEqual([
      "--border",
      "--fallback-border",
      "--brand",
    ]);
  });
});

describe("sheetOwnerFromNode and ruleSource", () => {
  it("resolves Vite data-vite-dev-id, data-href, data-source and plain style tags", () => {
    expect(sheetOwnerFromNode({ localName: "style", attributes: ["data-vite-dev-id", "/app/src/styles.css"] })).toEqual(
      { label: "/app/src/styles.css", isFile: true },
    );
    expect(sheetOwnerFromNode({ localName: "style", attributes: ["data-href", "/chunks/app.css"] })).toEqual({
      label: "/chunks/app.css",
      isFile: true,
    });
    expect(sheetOwnerFromNode({ localName: "style", attributes: ["type", "text/css"] })).toEqual({
      label: "a <style> element",
      isFile: false,
    });
  });

  it("formats URL, inline, owner-file and constructed stylesheet sources", () => {
    const sheets = new Map<string, SheetHeader>([
      ["external", { styleSheetId: "external", sourceURL: "http://localhost:5173/app.css", isInline: false }],
      [
        "inline",
        { styleSheetId: "inline", sourceURL: "http://localhost:5173/index.html", isInline: true, startLine: 5 },
      ],
      ["vite", { styleSheetId: "vite", sourceURL: "", isInline: false, ownerNode: 42 }],
      ["plainStyle", { styleSheetId: "plainStyle", sourceURL: "", isInline: false, ownerNode: 43 }],
      ["constructed", { styleSheetId: "constructed", sourceURL: "", isInline: false }],
    ]);
    const owners = new Map<string, SheetOwner>([
      ["vite", { label: "/app/src/styles.css", isFile: true }],
      ["plainStyle", { label: "a <style> element", isFile: false }],
    ]);
    expect(ruleSource(rule(".a", {}, "external", 9).rule, sheets, owners)).toBe("http://localhost:5173/app.css:10");
    expect(ruleSource(rule(".a", {}, "inline", 3).rule, sheets, owners)).toBe("http://localhost:5173/index.html:9");
    expect(ruleSource(rule(".a", {}, "vite", 130).rule, sheets, owners)).toBe("/app/src/styles.css:131");
    expect(ruleSource(rule(".a", {}, "plainStyle", 2).rule, sheets, owners)).toBe("a <style> element");
    expect(ruleSource(rule(".a", {}, "constructed", 2).rule, sheets, owners)).toBe("a style sheet made by a script");
  });
});

describe("analyzeStyles", () => {
  const viteSheet: SheetHeader = { styleSheetId: "s1", sourceURL: "", isInline: false, ownerNode: 10 };
  const sheets = new Map([["s1", viteSheet]]);
  const owners = new Map<string, SheetOwner>([["s1", { label: "/app/src/styles.css", isFile: true }]]);

  it("traces inherited custom properties in cascade order, including chains and ancestor inline styles", () => {
    const matched: MatchedStyles = {
      matchedCSSRules: [rule(".promo-banner", { background: "var(--brand)", color: "#fff" }, "s1", 10)],
      // CDP gives nearest ancestor first: [parent (.theme-scope), grandparent (body), root (:root)]
      inherited: [
        {
          matchedCSSRules: [rule(".theme-scope", { "--brand": "var(--accent)", padding: "8px" }, "s1", 4)],
          inlineStyle: cssStyle({ "--accent": "#f97316" }),
        },
        {
          matchedCSSRules: [rule("*", { "--accent": "#000000" }, "s1", 2)],
        },
        {
          matchedCSSRules: [
            rule("*", { "--accent": "#000000" }, "s1", 2),
            rule(":root", { "--accent": "#1f9d55", "--unused": "#999" }, "s1", 0),
          ],
        },
      ],
    };

    const extracted = extractStyles(matched, sheets);
    expect(extracted.sheetIds).toEqual(["s1"]);

    const result = analyzeStyles({
      computedStyle: computedList({
        "background-color": "rgb(249, 115, 22)",
        "background-image": "none",
        "background-attachment": "scroll",
        "background-blend-mode": "normal",
        "background-clip": "border-box",
        "background-origin": "padding-box",
        "background-position-x": "0%",
        "background-position-y": "0%",
        "background-repeat": "repeat",
        "background-size": "auto",
        color: "rgb(255, 255, 255)",
        "--brand": " #f97316 ",
        "--accent": " #f97316",
      }),
      matched,
      sheets,
      owners,
    });

    expect(result.computed).toEqual({
      "background-color": "rgb(249, 115, 22)",
      color: "rgb(255, 255, 255)",
      "--brand": "#f97316",
      "--accent": "#f97316",
    });
    expect(result.rules).toEqual([
      {
        selector: ".promo-banner",
        source: "/app/src/styles.css:11",
        properties: { background: "var(--brand)", color: "#fff" },
      },
    ]);
    // Farthest ancestor first, winning last; duplicate `*` rule across ancestors collapsed to winning copy
    expect(result.inherited).toEqual([
      { selector: ":root", source: "/app/src/styles.css:1", properties: { "--accent": "#1f9d55" } },
      { selector: "*", source: "/app/src/styles.css:3", properties: { "--accent": "#000000" } },
      { selector: ".theme-scope", source: "/app/src/styles.css:5", properties: { "--brand": "var(--accent)" } },
      { selector: "", source: "the parent element's style attribute", properties: { "--accent": "#f97316" } },
    ]);
  });

  it("includes requested inheritable properties from ancestors, not non-inheritable ones", () => {
    const matched: MatchedStyles = {
      matchedCSSRules: [rule(".checkout", { color: "rgb(255, 255, 255)", background: "#5b5fc7" }, "s1", 20)],
      inherited: [
        {
          matchedCSSRules: [rule("body", { color: "#1c1c1e", "background-color": "#fff" }, "s1", 0)],
        },
      ],
    };
    const result = analyzeStyles({
      computedStyle: computedList({ color: "rgb(255, 255, 255)", "background-color": "rgb(91, 95, 199)" }),
      matched,
      sheets,
      owners,
      wanted: ["color", "background-color"],
    });
    expect(result.computed).toEqual({ color: "rgb(255, 255, 255)", "background-color": "rgb(91, 95, 199)" });
    expect(result.rules).toEqual([
      { selector: ".checkout", source: "/app/src/styles.css:21", properties: { color: "rgb(255, 255, 255)" } },
    ]);
    expect(result.inherited).toEqual([
      { selector: "body", source: "/app/src/styles.css:1", properties: { color: "#1c1c1e" } },
    ]);
  });

  it("collapses shorthands accurately without dropping non-prefixed longhands or dumping defaults", () => {
    const matched: MatchedStyles = {
      matchedCSSRules: [
        rule(
          ".card",
          {
            padding: "14px 18px",
            margin: "0 0 24px",
            "border-radius": "10px",
            gap: "12px",
            inset: "0",
            flex: "1",
            border: "1px solid #d9dee7",
            "border-left": "4px solid #6366f1",
            overflow: "hidden auto",
            background: "linear-gradient(red, blue) no-repeat",
          },
          "s1",
          0,
        ),
      ],
    };
    const result = analyzeStyles({
      computedStyle: computedList({
        "padding-top": "14px",
        "padding-right": "18px",
        "padding-bottom": "14px",
        "padding-left": "18px",
        "padding-block-start": "14px",
        "padding-block-end": "14px",
        "margin-top": "0px",
        "margin-right": "0px",
        "margin-bottom": "24px",
        "margin-left": "0px",
        "border-top-left-radius": "10px",
        "border-top-right-radius": "10px",
        "border-bottom-right-radius": "10px",
        "border-bottom-left-radius": "10px",
        "row-gap": "12px",
        "column-gap": "12px",
        top: "0px",
        right: "0px",
        bottom: "0px",
        left: "0px",
        "flex-grow": "1",
        "flex-shrink": "1",
        "flex-basis": "0%",
        "flex-direction": "row",
        "flex-wrap": "nowrap",
        "flex-line-count": "1",
        "border-top-width": "1px",
        "border-top-style": "solid",
        "border-top-color": "rgb(217, 222, 231)",
        "border-right-width": "1px",
        "border-right-style": "solid",
        "border-right-color": "rgb(217, 222, 231)",
        "border-bottom-width": "1px",
        "border-bottom-style": "solid",
        "border-bottom-color": "rgb(217, 222, 231)",
        "border-left-width": "4px",
        "border-left-style": "solid",
        "border-left-color": "rgb(99, 102, 241)",
        "overflow-x": "hidden",
        "overflow-y": "auto",
        "background-color": "rgba(0, 0, 0, 0)",
        "background-image": "linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))",
        "background-repeat": "no-repeat",
        "background-attachment": "scroll",
        "background-blend-mode": "normal",
        "background-clip": "border-box",
        "background-origin": "padding-box",
        "background-position-x": "0%",
        "background-position-y": "0%",
        "background-size": "auto",
      }),
      matched,
      sheets,
      owners,
    });

    expect(result.computed).toEqual({
      padding: "14px 18px",
      margin: "0px 0px 24px",
      "border-radius": "10px",
      gap: "12px",
      inset: "0px",
      flex: "1 1 0%",
      "border-top": "1px solid rgb(217, 222, 231)",
      "border-right": "1px solid rgb(217, 222, 231)",
      "border-bottom": "1px solid rgb(217, 222, 231)",
      "border-left": "4px solid rgb(99, 102, 241)",
      overflow: "hidden auto",
      "background-image": "linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))",
      "background-repeat": "no-repeat",
    });
  });

  it("collapses uniform and none borders, and preserves elliptical border-radius corners", () => {
    const matched: MatchedStyles = {
      matchedCSSRules: [rule(".box", { border: "0", outline: "none", "border-radius": "10px / 20px" }, "s1", 0)],
    };
    const result = analyzeStyles({
      computedStyle: computedList({
        "border-top-width": "0px",
        "border-top-style": "none",
        "border-top-color": "rgb(0, 0, 0)",
        "border-right-width": "0px",
        "border-right-style": "none",
        "border-right-color": "rgb(0, 0, 0)",
        "border-bottom-width": "0px",
        "border-bottom-style": "none",
        "border-bottom-color": "rgb(0, 0, 0)",
        "border-left-width": "0px",
        "border-left-style": "none",
        "border-left-color": "rgb(0, 0, 0)",
        "outline-width": "0px",
        "outline-style": "none",
        "outline-color": "rgb(0, 0, 0)",
        "border-top-left-radius": "10px 20px",
        "border-top-right-radius": "10px 20px",
        "border-bottom-right-radius": "10px 20px",
        "border-bottom-left-radius": "10px 20px",
      }),
      matched,
      sheets,
      owners,
    });
    expect(result.computed).toEqual({
      border: "none",
      outline: "none",
      "border-top-left-radius": "10px 20px",
      "border-top-right-radius": "10px 20px",
      "border-bottom-right-radius": "10px 20px",
      "border-bottom-left-radius": "10px 20px",
    });
  });
});
