import { connect } from "cloudflare:sockets";
import { WispSession } from "./wisp-session.js";

const WISP_PATH = "/wisp/";
const PAGES_ORIGIN = "https://itstheif1.github.io";

export default {
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname !== WISP_PATH) {
      return new Response("Not found\n", { status: 404 });
    }
    if (request.method !== "GET") {
      return new Response("Method not allowed\n", { status: 405 });
    }
    if (request.headers.get("origin") !== PAGES_ORIGIN) {
      return new Response("Forbidden\n", { status: 403 });
    }
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      return new Response("WebSocket upgrade required\n", {
        status: 426,
        headers: { upgrade: "websocket", "cache-control": "no-store" },
      });
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    server.accept();
    new WispSession(server, connect);
    return new Response(null, { status: 101, webSocket: client });
  },
};
