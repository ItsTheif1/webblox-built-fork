const CONNECT = 0x01;
const DATA = 0x02;
const CONTINUE = 0x03;
const CLOSE = 0x04;
const TCP = 0x01;

const CLOSE_NORMAL = 0x02;
const CLOSE_NETWORK = 0x03;
const CLOSE_INVALID = 0x41;
const CLOSE_UNREACHABLE = 0x42;
const CLOSE_TIMEOUT = 0x43;
const CLOSE_REFUSED = 0x44;
const CLOSE_BLOCKED = 0x48;
const CLOSE_THROTTLED = 0x49;

const HEADER_SIZE = 5;
const INITIAL_CREDIT = 64;
const MAX_STREAMS = 16;
const MAX_QUEUED_PACKETS = INITIAL_CREDIT;
const MAX_QUEUED_BYTES = 4 * 1024 * 1024;
const MAX_PACKET_BYTES = 64 * 1024;
const MAX_DATA_BYTES = MAX_PACKET_BYTES - HEADER_SIZE;
const CONNECT_TIMEOUT_MS = 10_000;

const decoder = new TextDecoder("utf-8", { fatal: true });
const empty = new Uint8Array(0);

export function allowedTarget(hostname, port) {
  if (typeof hostname !== "string" || hostname.length > 253 || port !== 443) return false;
  if (!/^[a-z0-9.-]+$/i.test(hostname) || hostname.startsWith(".") || hostname.endsWith(".") || hostname.includes("..")) return false;
  const validLabels = hostname.split(".").every((label) =>
    label.length > 0 && label.length <= 63 && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
  if (!validLabels) return false;
  const host = hostname.toLowerCase();
  return ["roblox.com", "rbxcdn.com", "robloxlabs.com"].some((domain) =>
    host === domain || host.endsWith(`.${domain}`));
}

export function packet(type, streamId, payload = empty) {
  const out = new Uint8Array(HEADER_SIZE + payload.byteLength);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, streamId >>> 0, true);
  out.set(payload, HEADER_SIZE);
  return out;
}

function uint32(value) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, true);
  return out;
}

async function asBytes(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data?.arrayBuffer === "function") return new Uint8Array(await data.arrayBuffer());
  return null;
}

function connectionCloseReason(error) {
  const message = String(error?.message ?? error);
  if (message === "connect timeout") return CLOSE_TIMEOUT;
  if (/refused|econnrefused/i.test(message)) return CLOSE_REFUSED;
  if (/prohibit|blocked|not allowed|cannot connect to the specified address/i.test(message)) return CLOSE_BLOCKED;
  return CLOSE_UNREACHABLE;
}

export class WispSession {
  constructor(websocket, connectSocket) {
    this.websocket = websocket;
    this.connectSocket = connectSocket;
    this.streams = new Map();
    this.closed = false;
    this.incoming = Promise.resolve();

    websocket.binaryType = "arraybuffer";
    websocket.addEventListener("message", (event) => {
      this.incoming = this.incoming.then(() => this.handle(event.data)).catch(() => {
        this.shutdown(1011, "Wisp relay error");
      });
    });
    websocket.addEventListener("close", () => this.shutdown(1000, "Closed", false));
    websocket.addEventListener("error", () => this.shutdown(1011, "WebSocket error", false));
    this.send(CONTINUE, 0, uint32(INITIAL_CREDIT));
  }

  send(type, streamId, payload = empty) {
    if (this.closed || this.websocket.readyState !== 1) return false;
    try {
      this.websocket.send(packet(type, streamId, payload));
      return true;
    } catch {
      this.shutdown(1011, "WebSocket send failed");
      return false;
    }
  }

  sendClose(streamId, reason) {
    this.send(CLOSE, streamId, new Uint8Array([reason]));
  }

  async handle(raw) {
    if (this.closed) return;
    const data = await asBytes(raw);
    if (!data || data.byteLength < HEADER_SIZE || data.byteLength > MAX_PACKET_BYTES) {
      this.shutdown(1002, "Malformed Wisp packet");
      return;
    }

    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const type = data[0];
    const streamId = view.getUint32(1, true);
    const payload = data.subarray(HEADER_SIZE);

    if (type === CONNECT) {
      this.beginStream(streamId, payload);
    } else if (type === DATA) {
      const stream = this.streams.get(streamId);
      if (stream) this.enqueue(stream, payload.slice());
    } else if (type === CLOSE) {
      this.closeStream(streamId);
    } else if (type !== CONTINUE) {
      this.shutdown(1002, "Unknown Wisp packet");
    }
  }

  beginStream(streamId, payload) {
    if (streamId === 0) {
      this.shutdown(1002, "Invalid stream ID");
      return;
    }
    if (this.streams.has(streamId) || payload.byteLength < 4) {
      this.sendClose(streamId, CLOSE_INVALID);
      return;
    }
    if (this.streams.size >= MAX_STREAMS) {
      this.sendClose(streamId, CLOSE_THROTTLED);
      return;
    }

    const streamType = payload[0];
    const port = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint16(1, true);
    let hostname;
    try {
      hostname = decoder.decode(payload.subarray(3)).toLowerCase();
    } catch {
      this.sendClose(streamId, CLOSE_INVALID);
      return;
    }
    if (streamType !== TCP || !allowedTarget(hostname, port)) {
      this.sendClose(streamId, CLOSE_BLOCKED);
      return;
    }

    const stream = {
      id: streamId,
      hostname,
      port,
      socket: null,
      reader: null,
      writer: null,
      queue: [],
      queuedBytes: 0,
      inFlightPackets: 0,
      clientCredit: INITIAL_CREDIT,
      dataWaiters: [],
      closed: false,
    };
    this.streams.set(streamId, stream);
    void this.openSocket(stream);
  }

  async openSocket(stream) {
    let timeout;
    try {
      const socket = this.connectSocket(
        { hostname: stream.hostname, port: stream.port },
        { secureTransport: "off", allowHalfOpen: true },
      );
      stream.socket = socket;
      try {
        await Promise.race([
          socket.opened,
          new Promise((_, reject) => {
            timeout = setTimeout(() => reject(new Error("connect timeout")), CONNECT_TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(timeout);
      }
      if (this.closed || stream.closed) {
        await socket.close().catch(() => {});
        return;
      }
      stream.reader = socket.readable.getReader();
      stream.writer = socket.writable.getWriter();
      void this.pumpToSocket(stream);
      void this.pumpToClient(stream);
    } catch (error) {
      if (!stream.closed) {
        this.sendClose(stream.id, connectionCloseReason(error));
        this.closeStream(stream.id);
      }
      if (stream.socket) await stream.socket.close().catch(() => {});
    }
  }

  enqueue(stream, data) {
    if (stream.clientCredit <= 0 ||
      stream.queue.length + stream.inFlightPackets >= MAX_QUEUED_PACKETS ||
      stream.queuedBytes + data.byteLength > MAX_QUEUED_BYTES) {
      this.sendClose(stream.id, CLOSE_INVALID);
      this.closeStream(stream.id);
      return;
    }
    stream.clientCredit -= 1;
    stream.queue.push(data);
    stream.queuedBytes += data.byteLength;
    stream.dataWaiters.shift()?.();
  }

  async dequeue(stream) {
    while (!stream.closed && stream.queue.length === 0) {
      await new Promise((resolve) => stream.dataWaiters.push(resolve));
    }
    if (stream.closed || stream.queue.length === 0) return null;
    const data = stream.queue.shift();
    stream.queuedBytes -= data.byteLength;
    stream.inFlightPackets += 1;
    return data;
  }

  async pumpToSocket(stream) {
    try {
      while (!stream.closed) {
        const data = await this.dequeue(stream);
        if (data === null) return;
        await stream.writer.write(data);
        stream.inFlightPackets -= 1;
        if (stream.clientCredit === 0 && stream.queue.length === 0 && stream.inFlightPackets === 0) {
          stream.clientCredit = INITIAL_CREDIT;
          this.send(CONTINUE, stream.id, uint32(INITIAL_CREDIT));
        }
      }
    } catch {
      if (!stream.closed) {
        this.sendClose(stream.id, CLOSE_NETWORK);
        this.closeStream(stream.id);
      }
    }
  }

  async pumpToClient(stream) {
    try {
      while (!stream.closed) {
        const { done, value } = await stream.reader.read();
        if (done) break;
        if (!value?.byteLength) continue;
        for (let offset = 0; offset < value.byteLength; offset += MAX_DATA_BYTES) {
          if (!this.send(DATA, stream.id, value.subarray(offset, offset + MAX_DATA_BYTES))) return;
        }
      }
      if (!stream.closed) {
        this.sendClose(stream.id, CLOSE_NORMAL);
        this.closeStream(stream.id);
      }
    } catch {
      if (!stream.closed) {
        this.sendClose(stream.id, CLOSE_NETWORK);
        this.closeStream(stream.id);
      }
    }
  }

  closeStream(streamId) {
    const stream = this.streams.get(streamId);
    if (!stream) return;
    this.streams.delete(streamId);
    stream.closed = true;
    stream.queue.length = 0;
    stream.queuedBytes = 0;
    for (const resolve of stream.dataWaiters.splice(0)) resolve();
    try { stream.reader?.cancel().catch(() => {}); } catch {}
    try { stream.writer?.abort().catch(() => {}); } catch {}
    try { stream.socket?.close().catch(() => {}); } catch {}
  }

  shutdown(code = 1000, reason = "Closed", closeSocket = true) {
    if (this.closed) return;
    this.closed = true;
    for (const streamId of [...this.streams.keys()]) this.closeStream(streamId);
    if (closeSocket && this.websocket.readyState === 1) {
      try { this.websocket.close(code, reason.slice(0, 100)); } catch {}
    }
  }
}
