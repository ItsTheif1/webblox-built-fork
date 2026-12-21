import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { allowedTarget, packet, WispSession } from "../cloudflare/wisp-session.js";

class FakeWebSocket extends EventTarget {
  readyState = 1;
  sent = [];

  send(data) {
    this.sent.push(new Uint8Array(data));
  }

  close() {
    this.readyState = 3;
  }

  message(data) {
    const event = new Event("message");
    Object.defineProperty(event, "data", { value: data });
    this.dispatchEvent(event);
  }
}

function connectFrame(streamId, hostname, port = 443) {
  const name = new TextEncoder().encode(hostname);
  const payload = new Uint8Array(3 + name.length);
  payload[0] = 1;
  new DataView(payload.buffer).setUint16(1, port, true);
  payload.set(name, 3);
  return packet(1, streamId, payload).buffer;
}

describe("Cloudflare Wisp relay", () => {
  test("allows only Roblox domains on TCP port 443", () => {
    assert.equal(allowedTarget("www.roblox.com", 443), true);
    assert.equal(allowedTarget("setup.rbxcdn.com", 443), true);
    assert.equal(allowedTarget("robloxlabs.com", 443), true);
    assert.equal(allowedTarget("roblox.com.attacker.test", 443), false);
    assert.equal(allowedTarget("roblox.com", 80), false);
    assert.equal(allowedTarget("bad..roblox.com", 443), false);
  });

  test("announces Wisp v1 and refuses destinations outside the allowlist", async () => {
    const websocket = new FakeWebSocket();
    let connectCalls = 0;
    const session = new WispSession(websocket, () => { connectCalls += 1; });

    const hello = websocket.sent[0];
    assert.equal(hello[0], 3);
    assert.equal(new DataView(hello.buffer).getUint32(5, true), 64);

    websocket.message(connectFrame(1, "example.com"));
    await session.incoming;

    const refusal = websocket.sent.at(-1);
    assert.equal(connectCalls, 0);
    assert.equal(refusal[0], 4);
    assert.equal(refusal[5], 0x48);
    session.shutdown();
  });

  test("opens permitted destinations with TLS handled by the browser", async () => {
    const websocket = new FakeWebSocket();
    let args;
    const socket = {
      opened: Promise.resolve(),
      readable: new ReadableStream(),
      writable: new WritableStream(),
      close: async () => {},
    };
    const session = new WispSession(websocket, (...values) => {
      args = values;
      return socket;
    });

    websocket.message(connectFrame(2, "www.roblox.com"));
    await session.incoming;
    await new Promise((resolve) => setTimeout(resolve, 0));

    assert.deepEqual(args, [
      { hostname: "www.roblox.com", port: 443 },
      { secureTransport: "off", allowHalfOpen: true },
    ]);
    session.shutdown();
  });

  test("allows sixteen streams and throttles the next one", async () => {
    const websocket = new FakeWebSocket();
    const sockets = [];
    const session = new WispSession(websocket, () => {
      const socket = {
        opened: Promise.resolve(),
        readable: new ReadableStream(),
        writable: new WritableStream(),
        close: async () => {},
      };
      sockets.push(socket);
      return socket;
    });

    for (let id = 1; id <= 17; id++) websocket.message(connectFrame(id, "www.roblox.com"));
    await session.incoming;
    await new Promise((resolve) => setTimeout(resolve, 0));

    const refusal = websocket.sent.at(-1);
    assert.equal(sockets.length, 16);
    assert.equal(refusal[0], 4);
    assert.equal(new DataView(refusal.buffer).getUint32(1, true), 17);
    assert.equal(refusal[5], 0x49);
    session.shutdown();
  });
});
