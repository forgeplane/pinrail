import { describe, expect, it } from "vitest";
import { errorText, frames } from "../src/capture/stack";

const chrome = `TypeError: total is not a function
    at checkout (http://localhost:5173/shop.js:12:5)
    at http://localhost:5173/shop.js:30:1`;
const firefox = `checkout@http://localhost:5173/shop.js:12:5
@http://localhost:5173/shop.js:30:1
`;
const read = [
  { function: "checkout", url: "http://localhost:5173/shop.js", line: 12, column: 5 },
  { function: "", url: "http://localhost:5173/shop.js", line: 30, column: 1 },
];

/** An error with the stack a browser gave it. */
const failed = (stack: string) => Object.assign(new TypeError("total is not a function"), { stack });

describe("frames", () => {
  it("reads the stacks of Chrome and Firefox alike", () => {
    expect(frames(chrome, 0)).toEqual(read);
    expect(frames(firefox, 0)).toEqual(read);
  });

  it("leaves out the first frames", () => {
    expect(frames(chrome, 1)).toEqual(read.slice(1));
    expect(frames(firefox, 1)).toEqual(read.slice(1));
  });
});

describe("errorText", () => {
  it("has the message once, before the stack", () => {
    expect(errorText(failed(chrome))).toBe(chrome);
    expect(errorText(failed(firefox))).toBe(`TypeError: total is not a function\n${firefox.trimEnd()}`);
  });
});
