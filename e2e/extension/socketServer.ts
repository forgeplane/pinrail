// A WebSocket server for the tests, on a free port of this computer: it
// answers each text message with the reply the test gives for it.

import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";

/** A text frame from the server, which is not masked. */
function textFrame(text: string): Buffer {
  const payload = Buffer.from(text);
  const head =
    payload.length < 126
      ? Buffer.from([0x81, payload.length])
      : Buffer.from([0x81, 126, payload.length >> 8, payload.length & 0xff]);
  return Buffer.concat([head, payload]);
}

/** The text messages in what a browser sent, which are masked. */
function textMessages(data: Buffer): string[] {
  const messages: string[] = [];
  let at = 0;
  while (at + 2 <= data.length) {
    const opcode = data[at] & 0x0f;
    let length = data[at + 1] & 0x7f;
    let start = at + 2;
    if (length === 126) {
      length = data.readUInt16BE(start);
      start += 2;
    }
    const mask = data.subarray(start, start + 4);
    const payload = Buffer.from(data.subarray(start + 4, start + 4 + length));
    for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    if (opcode === 1) messages.push(payload.toString());
    at = start + 4 + length;
  }
  return messages;
}

/** Starts the server; `reply` gives the answer to a message. */
export async function socketServer(reply: (message: string) => string): Promise<{ url: string; close(): void }> {
  const server = http.createServer((_, response) => response.writeHead(404).end());
  server.on("upgrade", (request: http.IncomingMessage, socket: Duplex) => {
    const accept = crypto
      .createHash("sha1")
      .update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );
    socket.on("data", (data: Buffer) => {
      for (const message of textMessages(data)) socket.write(textFrame(reply(message)));
    });
    socket.on("error", () => {});
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/live`,
    close: () => server.close(),
  };
}
