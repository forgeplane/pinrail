// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { check } from "../src/a11y/check";

afterEach(() => document.body.replaceChildren());

const rules = async (selector: string | null, limit = 5) => {
  const answer = await check(selector, limit);
  if (!answer.ok) throw new Error(answer.error);
  return answer.report.problems;
};

describe("check", () => {
  it("names the elements with a problem, the rule and how to fix it", async () => {
    document.body.innerHTML = `<main><h1>Shop</h1><input class="coupon" type="text"></main>`;
    const label = (await rules(null)).find((problem) => problem.rule === "label");
    expect(label).toMatchObject({ impact: "critical", wcag: ["4.1.2"], count: 1 });
    expect(label?.elements[0]).toMatchObject({ selector: "input", html: '<input class="coupon" type="text">' });
    expect(label?.elements[0].fix).toContain("Element does not have an implicit (wrapped) <label>");
  });

  it("checks only the element a selector names and what is inside it", async () => {
    document.body.innerHTML = `<img src="a.png"><form><input type="text"></form>`;
    expect((await rules("form")).map((problem) => problem.rule)).toEqual(["label"]);
  });

  it("reports a wrong role, a tabindex above zero and a focusable element without a role", async () => {
    document.body.innerHTML = `<main><div role="buton">a</div><button tabindex="3">b</button><div tabindex="0">c</div></main>`;
    const found = (await rules("main")).map((problem) => problem.rule);
    expect(found).toEqual(expect.arrayContaining(["aria-roles", "tabindex", "focus-order-semantics"]));
  });

  it("counts every element with a problem, and lists up to the limit", async () => {
    document.body.innerHTML = `<main>${`<img src="a.png">`.repeat(4)}</main>`;
    const [problem] = await rules("main", 2);
    expect(problem).toMatchObject({ rule: "image-alt", count: 4 });
    expect(problem.elements).toHaveLength(2);
  });

  it("finds an element in a shadow root, and names those inside one with >>>", async () => {
    document.body.innerHTML = `<main><x-card></x-card></main>`;
    document.querySelector("x-card")!.attachShadow({ mode: "open" }).innerHTML = `<p><img src="a.png"></p>`;
    const inside = await rules("x-card >>> p");
    expect(inside.map((problem) => problem.rule)).toEqual(["image-alt"]);
    expect(inside[0].elements[0].selector).toBe("x-card >>> img");
  });

  it("says when the selector is invalid or matches nothing", async () => {
    expect(await check("[", 5)).toEqual({ ok: false, error: "invalid" });
    expect(await check(".gone", 5)).toEqual({ ok: false, error: "not_found" });
  });

  it("answers two checks asked for at the same time", async () => {
    document.body.innerHTML = `<main><img src="a.png"></main>`;
    const both = await Promise.all([rules("main"), rules("main")]);
    expect(both.map((problems) => problems[0].rule)).toEqual(["image-alt", "image-alt"]);
  });
});
