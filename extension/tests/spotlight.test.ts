import { describe, expect, it } from "vitest";
import { agentDisplayName, selectorFromEval, speakerFor, spotlightFor } from "../src/shared/spotlight";

describe("agentDisplayName & speakerFor", () => {
  it("maps known agent ids to short display names and falls back cleanly", () => {
    expect(agentDisplayName("claude-code")).toBe("Claude");
    expect(agentDisplayName("antigravity")).toBe("Antigravity");
    expect(agentDisplayName("codex")).toBe("Codex");
    expect(agentDisplayName("hermes-agent")).toBe("Hermes");
    expect(agentDisplayName("custom-cli")).toBe("Custom");
    expect(agentDisplayName("")).toBe("Agent");
  });

  it("adds the session name only when several sessions of the same agent share the tab", () => {
    expect(speakerFor("claude-code", "Fix checkout", 1)).toBe("Claude");
    expect(speakerFor("claude-code", "Fix checkout", 2)).toBe("Claude (Fix checkout)");
    expect(speakerFor("claude-code", "A very long session title that needs trimming", 2)).toBe(
      "Claude (A very long session t…)",
    );
  });
});

describe("selectorFromEval", () => {
  it("extracts static selectors from querySelector, getElementById, and getElementsByClassName", () => {
    expect(selectorFromEval('document.querySelector(".promo-banner")?.textContent')).toBe(".promo-banner");
    expect(selectorFromEval("document.querySelectorAll('ul.items li').length")).toBe("ul.items li");
    expect(selectorFromEval('document.getElementById("checkout-btn").click()')).toBe("#checkout-btn");
    expect(selectorFromEval('document.getElementById("row:1")')).toBe('[id="row:1"]');
    expect(selectorFromEval('document.getElementsByClassName("card")[0]')).toBe(".card");
  });

  it("picks the earliest selector and ignores dynamic template literals or plain expressions", () => {
    expect(selectorFromEval('const a = document.getElementById("first"); document.querySelector(".second")')).toBe(
      "#first",
    );
    expect(selectorFromEval("document.querySelector(`.row-${i}`)")).toBeNull();
    expect(selectorFromEval("document.title")).toBeNull();
    expect(selectorFromEval("1 + 2")).toBeNull();
  });
});

describe("spotlightFor", () => {
  it("formats dom, styles, source, screenshot, and eval commands", () => {
    expect(spotlightFor({ command: "styles", params: { selector: ".promo-banner" } }, "Claude")).toEqual({
      label: "Claude · reading .promo-banner styles",
      selector: ".promo-banner",
    });
    expect(spotlightFor({ command: "dom", params: { selector: "ul.items" } }, "Claude")).toEqual({
      label: "Claude · reading ul.items",
      selector: "ul.items",
    });
    expect(spotlightFor({ command: "dom", params: { selector: "ul.items", html: true } }, "Claude")).toEqual({
      label: "Claude · reading ul.items HTML",
      selector: "ul.items",
    });
    expect(spotlightFor({ command: "dom", params: { selector: "ul.items", a11y: true } }, "Claude")).toEqual({
      label: "Claude · reading ul.items accessibility",
      selector: "ul.items",
    });
    expect(spotlightFor({ command: "dom", params: {} }, "Claude")).toEqual({
      label: "Claude · reading page DOM",
      selector: null,
    });
    expect(spotlightFor({ command: "dom", params: { selector: "body" } }, "Claude")).toEqual({
      label: "Claude · reading page DOM",
      selector: null,
    });
    expect(spotlightFor({ command: "source", params: { selector: "button.save" } }, "Codex")).toEqual({
      label: "Codex · reading button.save source",
      selector: "button.save",
    });
    expect(spotlightFor({ command: "screenshot", params: { selector: ".card" } }, "Claude")).toEqual({
      label: "Claude · capturing .card",
      selector: ".card",
    });
    expect(spotlightFor({ command: "screenshot", params: {} }, "Claude")).toEqual({
      label: "Claude · capturing page",
      selector: null,
    });
    expect(spotlightFor({ command: "a11y", params: { selector: "form.cart" } }, "Claude")).toEqual({
      label: "Claude · checking accessibility of form.cart",
      selector: "form.cart",
    });
    expect(spotlightFor({ command: "a11y", params: {} }, "Claude")).toEqual({
      label: "Claude · checking accessibility of page",
      selector: null,
    });
    expect(spotlightFor({ command: "screenshot", params: { full_page: true } }, "Claude")).toEqual({
      label: "Claude · capturing full page",
      selector: null,
    });
    expect(
      spotlightFor({ command: "eval", params: { expression: "document.querySelector('h1').textContent" } }, "Claude"),
    ).toEqual({
      label: "Claude · running JS on h1",
      selector: "h1",
    });
    expect(spotlightFor({ command: "eval", params: { expression: "document.title" } }, "Claude")).toEqual({
      label: "Claude · running JavaScript",
      selector: null,
    });
    expect(spotlightFor({ command: "click", params: { selector: "button.save" } }, "Claude")).toEqual({
      label: "Claude · clicking button.save",
      selector: "button.save",
    });
    expect(spotlightFor({ command: "type", params: { selector: "input#email", text: "a@b.com" } }, "Claude")).toEqual({
      label: "Claude · typing in input#email",
      selector: "input#email",
    });
    expect(spotlightFor({ command: "press", params: { key: "Enter", selector: "input#q" } }, "Claude")).toEqual({
      label: "Claude · pressing Enter on input#q",
      selector: "input#q",
    });
    expect(spotlightFor({ command: "select", params: { selector: "select#plan", values: ["pro"] } }, "Claude")).toEqual(
      {
        label: "Claude · selecting in select#plan",
        selector: "select#plan",
      },
    );
    expect(spotlightFor({ command: "upload", params: { selector: "input[type=file]" } }, "Claude")).toEqual({
      label: "Claude · uploading to input[type=file]",
      selector: "input[type=file]",
    });
    expect(spotlightFor({ command: "drag", params: { source: ".card", target: ".done" } }, "Claude")).toEqual({
      label: "Claude · dragging .card → .done",
      selector: ".done",
    });
    expect(spotlightFor({ command: "wait", params: { selector: ".toast" } }, "Claude")).toEqual({
      label: "Claude · found .toast",
      selector: ".toast",
    });
    expect(spotlightFor({ command: "wait", params: { selector: ".spinner", gone: true } }, "Claude")).toBeNull();
  });

  it("ignores non-inspecting commands and keeps full selector while truncating long labels", () => {
    expect(spotlightFor({ command: "reload", params: {} }, "Claude")).toBeNull();
    expect(spotlightFor({ command: "navigate", params: { url: "http://localhost/" } }, "Claude")).toBeNull();
    expect(spotlightFor({ command: "body", params: { key: "1" } }, "Claude")).toBeNull();

    const long = "main > section.settings > form.profile > div.actions > button.primary.save";
    const spec = spotlightFor({ command: "styles", params: { selector: long } }, "Claude");
    expect(spec?.selector).toBe(long);
    expect(spec?.label.length).toBeLessThan(70);
    expect(spec?.label).toContain("… styles");
  });
});
