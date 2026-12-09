import { describe, expect, it } from "vitest";
import {
  MAX_FRAME_TEXT,
  MAX_MESSAGE,
  MAX_STACK,
  REDACTED,
  capture,
  messageText,
  redactHeaders,
  type RemoteObject,
} from "../src/shared/capture";

const text = (value: string): RemoteObject => ({ type: "string", value });
const number = (value: number): RemoteObject => ({ type: "number", value, description: String(value) });

describe("redactHeaders", () => {
  it("hides the values of cookies and credentials, whatever the case of their names", () => {
    const headers = {
      Accept: "application/json",
      cookie: "session=abc",
      "Set-Cookie": "session=abc; HttpOnly",
      AUTHORIZATION: "Bearer secret",
      "Proxy-Authorization": "Basic c2VjcmV0",
      "X-Api-Key": "left as it is",
    };
    expect(redactHeaders(headers, true)).toEqual({
      Accept: "application/json",
      cookie: REDACTED,
      "Set-Cookie": REDACTED,
      AUTHORIZATION: REDACTED,
      "Proxy-Authorization": REDACTED,
      "X-Api-Key": "left as it is",
    });
  });

  it("leaves them when the person shows them", () => {
    const headers = { Cookie: "session=abc" };
    expect(redactHeaders(headers, false)).toBe(headers);
  });
});

describe("messageText", () => {
  it("joins the arguments as the console prints them", () => {
    expect(messageText([text("saved"), number(3), { type: "undefined" }, { type: "object", subtype: "null" }])).toBe(
      "saved 3 undefined null",
    );
  });

  it("fills in the format of the first argument", () => {
    const args = [text("%s took %d ms %cfast"), text("save"), number(12), text("color: green"), text("ok")];
    expect(messageText(args)).toBe("save took 12 ms fast ok");
  });

  it("writes an object out as far as the browser previews it", () => {
    const object: RemoteObject = {
      type: "object",
      description: "Object",
      preview: {
        type: "object",
        description: "Object",
        overflow: true,
        properties: [
          { name: "name", type: "string", value: "Pencil" },
          { name: "price", type: "number", value: "2.5" },
          { name: "tags", type: "object", subtype: "array", value: "Array(2)" },
          {
            name: "stock",
            type: "object",
            valuePreview: {
              type: "object",
              description: "Stock",
              properties: [{ name: "left", type: "number", value: "0" }],
            },
          },
        ],
      },
    };
    expect(messageText([text("item"), object])).toBe(
      'item {name: "Pencil", price: 2.5, tags: […], stock: Stock {left: 0}, …}',
    );
  });

  it("prints an error as its stack", () => {
    const error: RemoteObject = {
      type: "object",
      subtype: "error",
      description: "TypeError: total is not a function\n    at checkout (cart.js:9:3)",
    };
    expect(messageText([error])).toContain("at checkout (cart.js:9:3)");
  });
});

describe("capture", () => {
  it("makes a console call an entry with where it was logged", () => {
    const captured = capture(
      "Runtime.consoleAPICalled",
      {
        type: "warning",
        args: [text("slow render")],
        timestamp: 1_700_000_000_123.4,
        stackTrace: {
          callFrames: [{ functionName: "render", url: "http://localhost/app.js", lineNumber: 9, columnNumber: 2 }],
        },
      },
      true,
    );
    expect(captured).toEqual({
      console: [
        {
          kind: "console",
          level: "warn",
          text: "slow render",
          at: 1_700_000_000_123,
          url: "http://localhost/app.js",
          line: 10,
          column: 3,
          stack: [{ function: "render", url: "http://localhost/app.js", line: 10, column: 3 }],
        },
      ],
    });
  });

  it("cuts a long message and a deep stack", () => {
    const frames = Array.from({ length: 40 }, (_, i) => ({
      functionName: `f${i}`,
      url: "http://localhost/app.js",
      lineNumber: i,
      columnNumber: 0,
    }));
    const captured = capture(
      "Runtime.consoleAPICalled",
      { type: "error", args: [text("x".repeat(MAX_MESSAGE + 500))], stackTrace: { callFrames: frames } },
      true,
    );
    const entry = captured!.console![0];
    expect(entry.text).toHaveLength(MAX_MESSAGE + 1);
    expect(entry.text.endsWith("…")).toBe(true);
    expect(entry.stack).toHaveLength(MAX_STACK);
  });

  it("makes an uncaught error an entry with its message and its stack", () => {
    const captured = capture(
      "Runtime.exceptionThrown",
      {
        timestamp: 5,
        exceptionDetails: {
          text: "Uncaught",
          url: "http://localhost/cart.js",
          lineNumber: 8,
          columnNumber: 2,
          exception: {
            type: "object",
            subtype: "error",
            description: "TypeError: total is not a function\n    at checkout",
          },
          stackTrace: {
            callFrames: [{ functionName: "checkout", url: "http://localhost/cart.js", lineNumber: 8, columnNumber: 2 }],
          },
        },
      },
      true,
    );
    expect(captured!.console![0]).toMatchObject({
      kind: "exception",
      level: "error",
      text: "TypeError: total is not a function",
      url: "http://localhost/cart.js",
      line: 9,
      stack: [{ function: "checkout", line: 9 }],
    });
  });

  it("takes what the browser itself logs, such as a failed load", () => {
    const captured = capture(
      "Log.entryAdded",
      {
        entry: {
          source: "network",
          level: "error",
          text: "Failed to load resource",
          url: "http://localhost/x.js",
          timestamp: 9,
        },
      },
      true,
    );
    expect(captured!.console![0]).toEqual({
      kind: "browser",
      level: "error",
      text: "Failed to load resource",
      at: 9,
      url: "http://localhost/x.js",
    });
  });

  it("forwards a request's headers without its cookies and credentials", () => {
    const sent = capture(
      "Network.requestWillBeSent",
      {
        requestId: "1000.2",
        type: "Fetch",
        timestamp: 11.5,
        wallTime: 1_700_000_000,
        request: {
          url: "http://localhost/api/save",
          method: "POST",
          hasPostData: true,
          headers: { Authorization: "Bearer s" },
        },
      },
      true,
    );
    expect(sent!.network![0]).toEqual({
      key: "1000.2",
      url: "http://localhost/api/save",
      method: "POST",
      type: "fetch",
      at: 1_700_000_000_000,
      started: 11.5,
      request_headers: { Authorization: REDACTED },
      has_body: true,
    });
    const extra = capture(
      "Network.requestWillBeSentExtraInfo",
      { requestId: "1000.2", headers: { Cookie: "a=b" } },
      true,
    );
    expect(extra!.network![0]).toEqual({ key: "1000.2", request_headers: { Cookie: REDACTED } });
    const answered = capture(
      "Network.responseReceivedExtraInfo",
      { requestId: "1000.2", headers: { "set-cookie": "a=b", "content-type": "text/plain" } },
      true,
    );
    expect(answered!.network![0]).toEqual({
      key: "1000.2",
      response_headers: { "set-cookie": REDACTED, "content-type": "text/plain" },
    });
    // the person shows them for this tab
    const shown = capture(
      "Network.requestWillBeSentExtraInfo",
      { requestId: "1000.2", headers: { Cookie: "a=b" } },
      false,
    );
    expect(shown!.network![0].request_headers).toEqual({ Cookie: "a=b" });
  });

  it("says how a request ended", () => {
    expect(
      capture("Network.loadingFinished", { requestId: "1", timestamp: 12, encodedDataLength: 2048 }, true),
    ).toEqual({ network: [{ key: "1", size: 2048, ended: 12 }] });
    expect(
      capture(
        "Network.loadingFailed",
        { requestId: "1", timestamp: 12, errorText: "net::ERR_FAILED", canceled: true },
        true,
      ),
    ).toEqual({ network: [{ key: "1", failed: "net::ERR_FAILED", canceled: true, ended: 12 }] });
    expect(
      capture("Network.loadingFailed", { requestId: "1", timestamp: 12, errorText: "", blockedReason: "csp" }, true),
    ).toEqual({ network: [{ key: "1", failed: "blocked: csp", ended: 12 }] });
  });

  it("marks a navigation of the page in the console and among the requests, and not one of a frame", () => {
    const moved = capture("Page.frameNavigated", { frame: { id: "A", url: "http://localhost/cart" } }, true);
    expect(moved!.console![0]).toMatchObject({ kind: "navigation", text: "Navigated to http://localhost/cart" });
    expect(moved!.network![0]).toMatchObject({ marker: "navigation", url: "http://localhost/cart" });
    expect(
      capture("Page.frameNavigated", { frame: { id: "B", parentId: "A", url: "http://ads.test/" } }, true),
    ).toBeNull();
  });

  it("keeps a WebSocket message's text, cut at the limit, and the size of binary data", () => {
    const sent = capture(
      "Network.webSocketFrameSent",
      { requestId: "9", response: { opcode: 1, payloadData: '{"op":"join"}' } },
      true,
    );
    expect(sent?.network?.[0]).toMatchObject({
      key: "9",
      count: { frames_sent: 1 },
      frame: { direction: "sent", opcode: 1, text: '{"op":"join"}', length: 13 },
    });
    const long = "x".repeat(MAX_FRAME_TEXT + 10);
    const received = capture(
      "Network.webSocketFrameReceived",
      { requestId: "9", response: { opcode: 1, payloadData: long } },
      true,
    );
    expect(received?.network?.[0].frame).toMatchObject({ direction: "received", length: MAX_FRAME_TEXT + 10 });
    expect((received?.network?.[0].frame as { text: string }).text).toHaveLength(MAX_FRAME_TEXT);
    const binary = capture(
      "Network.webSocketFrameReceived",
      { requestId: "9", response: { opcode: 2, payloadData: "AAECAw==" } },
      true,
    );
    expect(binary?.network?.[0].frame).toMatchObject({ opcode: 2, bytes: 4 });
  });

  it("forwards nothing of the events it has no use for", () => {
    expect(capture("Network.dataReceived", { requestId: "1" }, true)).toBeNull();
  });
});
