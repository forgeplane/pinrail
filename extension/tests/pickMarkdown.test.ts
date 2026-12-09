import { describe, expect, it } from "vitest";
import type { ElementPick, RegionPick } from "../src/shared/pick";
import { formatPickMarkdown } from "../src/shared/pickMarkdown";

describe("formatPickMarkdown", () => {
  it("formats an element pick with component source, styles and fenced HTML", () => {
    const pick: ElementPick = {
      kind: "element",
      selector: "form.settings > button.save",
      tag: "button",
      id: null,
      classes: ["save", "primary"],
      attributes: { type: "submit" },
      text: "Save changes",
      html: '<button class="save primary" type="submit">Save changes</button>',
      role: "button",
      name: "Save changes",
      styles: {
        display: "inline-flex",
        color: "rgb(255, 255, 255)",
        "background-color": "rgb(89, 101, 203)",
      },
      component: {
        framework: "react",
        names: ["SaveButton", "SettingsForm"],
        file: "/src/SaveButton.tsx",
        line: 12,
        column: 5,
      },
      rect: { x: 480.4, y: 220.2, width: 120.4, height: 36.1 },
      viewport: { width: 1280, height: 720 },
      device_pixel_ratio: 2,
      scroll: { x: 0, y: 0 },
      page: { url: "http://localhost:5173/settings", title: "Settings" },
    };

    expect(formatPickMarkdown(pick)).toBe(
      [
        "## `form.settings > button.save`",
        "",
        "- **Page:** Settings (`http://localhost:5173/settings`)",
        "- **Component:** `SaveButton` in `SettingsForm` — `/src/SaveButton.tsx:12:5` (react)",
        '- **Element:** `<button class="save primary">` "Save changes" (role: button, name: "Save changes")',
        "- **Box:** 120×36 px at (480, 220)",
        "- **Styles:** `display: inline-flex; color: rgb(255, 255, 255); background-color: rgb(89, 101, 203)`",
        "",
        "```html",
        '<button class="save primary" type="submit">Save changes</button>',
        "```",
        "",
      ].join("\n"),
    );
  });

  it("names where a Phoenix component is used", () => {
    const md = formatPickMarkdown({
      kind: "element",
      selector: "button.save",
      tag: "button",
      id: null,
      classes: ["save"],
      text: "Save",
      html: '<button class="save">Save</button>',
      role: "button",
      name: "Save",
      styles: {},
      component: {
        framework: "phoenix",
        names: ["AppWeb.CoreComponents.button"],
        file: "lib/app_web/components/core_components.ex",
        line: 123,
        column: null,
        caller: { file: "lib/app_web/live/user_live.ex", line: 31 },
      },
      rect: { x: 0, y: 0, width: 80, height: 30 },
      page: { url: "http://localhost:4000/users", title: "Users" },
    });
    expect(md).toContain(
      "- **Component:** `AppWeb.CoreComponents.button` — `lib/app_web/components/core_components.ex:123` — used at `lib/app_web/live/user_live.ex:31` (phoenix)",
    );
  });

  it("widens the code fence when HTML contains triple backticks and omits empty fields", () => {
    const md = formatPickMarkdown({
      kind: "element",
      selector: "pre.snippet",
      tag: "pre",
      classes: [],
      text: "",
      html: "<pre>```js\n1 + 1\n```</pre>",
      role: null,
      name: null,
      styles: {},
      component: null,
      page: { url: "http://localhost:5173/", title: "" },
    });
    expect(md).toContain("- **Page:** `http://localhost:5173/`");
    expect(md).not.toContain("**Component:**");
    expect(md).not.toContain("**Styles:**");
    expect(md).toContain("````html\n<pre>```js\n1 + 1\n```</pre>\n````");
  });

  it("formats region picks and SentPick notes", () => {
    const pick: RegionPick = {
      kind: "region",
      rect: { x: 10, y: 20, width: 310, height: 48 },
      viewport: { width: 1280, height: 720 },
      device_pixel_ratio: 1,
      scroll: { x: 0, y: 0 },
      page: { url: "http://localhost:5173/settings", title: "Settings" },
      frame: { selector: "iframe.preview", url: "http://localhost:5173/frame" },
      elements: [
        { selector: "input.search", tag: "input", id: null, classes: ["search"] },
        { selector: "div.filters", tag: "div", id: null, classes: ["filters"] },
      ],
    };

    expect(formatPickMarkdown(pick)).toBe(
      [
        "## Region (310×48 px)",
        "",
        "- **Page:** Settings (`http://localhost:5173/settings`)",
        "- **Box:** 310×48 px at (10, 20)",
        "- **Frame:** `iframe.preview` (`http://localhost:5173/frame`)",
        "- **Elements inside:**",
        "  - `input.search` (`<input>`)",
        "  - `div.filters` (`<div>`)",
        "",
      ].join("\n"),
    );

    const sentMd = formatPickMarkdown({
      kind: "element",
      selector: "#banner",
      comment: "Too wide on mobile",
      page: { url: "http://localhost:5173/", title: "Home" },
    });
    expect(sentMd).toContain("- **Note:** Too wide on mobile");
  });
});
