// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { KEPT_FOR, clickTarget, labelOf, replayWindow, typedStep } from "../src/shared/recording";

afterEach(() => document.body.replaceChildren());

function field(html: string, value: string) {
  document.body.innerHTML = html;
  const input = document.body.querySelector("input, textarea") as HTMLInputElement;
  input.value = value;
  return input;
}

describe("typedStep", () => {
  it("keeps the text typed into a plain text field, with its label", () => {
    const input = field('<label for="q">Search</label><input id="q" type="search">', "red shoes");
    expect(typedStep(input, "#q", 5, "http://shop/")).toEqual({
      at: 5,
      kind: "type",
      selector: "#q",
      label: "Search",
      text: "red shoes",
      chars: 9,
      url: "http://shop/",
    });
  });

  it("keeps only the length of a password, an email or a field named like a secret", () => {
    for (const html of [
      '<input type="password" name="pw">',
      '<input type="email" name="email">',
      '<input type="text" name="api_token">',
      '<input type="text" autocomplete="cc-number" name="number">',
    ]) {
      const step = typedStep(field(html, "hunter22"), "input", 0, "");
      expect(step.text, html).toBeUndefined();
      expect(step.chars, html).toBe(8);
    }
  });
});

describe("labelOf", () => {
  it("names an element by its aria-label, its text, then its placeholder", () => {
    document.body.innerHTML = `
      <button id="a" aria-label="Close dialog">×</button>
      <button id="b">  Save
        changes </button>
      <input id="c" placeholder="Your name" value="Alex">`;
    expect(labelOf(document.getElementById("a")!)).toBe("Close dialog");
    expect(labelOf(document.getElementById("b")!)).toBe("Save changes");
    expect(labelOf(document.getElementById("c")!)).toBe("Your name");
  });
});

describe("clickTarget", () => {
  it("is the button or link around what was clicked", () => {
    document.body.innerHTML = '<a href="/cart"><span><b id="icon">🛒</b></span></a><p id="plain">Text</p>';
    expect(clickTarget(document.getElementById("icon")!).tagName).toBe("A");
    expect(clickTarget(document.getElementById("plain")!).id).toBe("plain");
  });
});

describe("replayWindow", () => {
  const now = 1_000_000_000;

  it("ends at the person's last message", () => {
    expect(replayWindow(now, 60_000, now - 10_000)).toEqual({ from: now - 70_000, to: now - 10_000, marked: true });
  });

  it("ends now without a message, or with one older than what is kept", () => {
    expect(replayWindow(now, 60_000, null)).toEqual({ from: now - 60_000, to: now, marked: false });
    expect(replayWindow(now, 60_000, now - KEPT_FOR - 1)).toEqual({ from: now - 60_000, to: now, marked: false });
  });
});
