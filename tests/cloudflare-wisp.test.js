import { describe, expect, test } from "bun:test";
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
    expect(allowedTarget("www.roblox.com", 443)).toBe(true);
    expect(allowedTarget("setup.rbxcdn.com", 443)).toBe(true);
    expect(allowedTarget("robloxlabs.com", 443)).toBe(true);
    expect(allowedTarget("roblox.com.attacker.test", 443)).toBe(false);
    expect(allowedTarget("roblox.com", 80)).toBe(false);
    expect(allowedTarget("bad..roblox.com", 443)).toBe(false);
  });

  test("announces Wisp v1 and refuses destinations outside the allowlist", async () => {
    const websocket = new FakeWebSocket();
    let connectCalls = 0;
    const session = new WispSession(websocket, () => { connectCalls += 1; });

    const hello = websocket.sent[0];
    expect(hello[0]).toBe(3);
    expect(new DataView(hello.buffer).getUint32(5, true)).toBe(128);

    websocket.message(connectFrame(1, "example.com"));
    await session.incoming;

    const refusal = websocket.sent.at(-1);
    expect(connectCalls).toBe(0);
    expect(refusal[0]).toBe(4);
    expect(refusal[5]).toBe(0x48);
    session.shutdown();
  });

  test("opens permitted destinations with TLS handled by the browser", async () => {
    const websocket = new FakeWebSocket();
    let args;
    const socket = {
      opened: Promise.resolve(),
      readable: new ReadableStream({ start(controller) { controller.close(); } }),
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

    expect(args).toEqual([
      { hostname: "www.roblox.com", port: 443 },
      { secureTransport: "off", allowHalfOpen: true },
    ]);
    session.shutdown();
  });
});
