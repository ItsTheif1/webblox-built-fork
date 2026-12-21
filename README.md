# webblox-built

Roblox's official browser client (binary type `WebClientApp`, an Emscripten
build) running on your own server, already built. Drop it into your site or
run it as-is.

Roblox's engine files are **not** in this repo. `bun run fetch:webblox` pulls
them straight from Roblox's CDN.

> Prefer having your agent build it from scratch? See
> [x8rr/webblox](https://github.com/x8rr/webblox).

## GitHub Pages

The repository includes a GitHub Actions workflow that downloads the engine,
creates the static Pages build, and deploys it to `https://<user>.github.io/<repo>/`.
The root page redirects to `/blox/`.

**Pages only hosts the static files; it cannot host the Wisp WebSocket relay.**
The game will not connect until `WISP_URL` points to a running Wisp server. This
repository currently has no `WISP_URL` Actions variable configured, so the page
will show a setup message instead of trying an invalid WebSocket path.

1. Deploy this app's `server.ts` on a host that supports persistent WebSocket
   connections. Install dependencies, run `bun run fetch:webblox`, set
   `HOST=0.0.0.0`, and start with `bun start` (or its equivalent). Use HTTPS
   and make sure the `/wisp/` WebSocket path is reachable publicly.
2. In GitHub, open **Settings → Secrets and variables → Actions → Variables**
   and add `WISP_URL` with the relay URL, e.g. `wss://your-host.example/wisp/`.
   Use a Wisp-compatible relay, not an ordinary WebSocket echo server.
3. In **Settings → Pages**, set **Source** to **GitHub Actions**, then rerun
   **Deploy to GitHub Pages**. The build will embed the configured relay URL.

The relay must allow Roblox domains on port 443. The bundled `server.ts`
configures that allowlist. Do not expose an unrestricted proxy. The page also
uses a service worker to add the cross-origin isolation headers needed for
`SharedArrayBuffer`.

## Quick start

Needs [Bun](https://bun.sh) and Node 18+ (for the fetch script).

```sh
bun install
bun run fetch:webblox   # downloads the engine into vendor/webblox/engine/
bun start               # http://127.0.0.1:8080/blox/
```

`PORT` and `HOST` change where it listens. The page must be served over HTTPS
(or from `localhost`) for service workers and `SharedArrayBuffer`.

Open `/blox/` for the launcher, or go straight to a game with
`/blox/?placeId=<id>` (`&gameInstanceId=<job id>` for one server). Joining
needs a signed-in Roblox session; see [Signing in](#signing-in).

## How it works

```mermaid
flowchart LR
  E[Engine<br/>WasmPlayer.js + workers] -- fetch/XHR to *.roblox.com --> SW[sw.js]
  SW -- postMessage --> H[host.js<br/>epoxy, cookie jar]
  H -- TLS inside the browser --> W[Wisp server /wisp/]
  W --> R[Roblox HTTPS APIs]
  E -- WebTransport, direct --> Q[*.qdmux.roblox.com<br/>game servers]
```

- `/blox/` is served **cross-origin isolated** (COOP `same-origin` + COEP
  `require-corp`): the engine runs on pthreads over a shared
  `WebAssembly.Memory`. It needs a top-level page in its own tab or window.
- Every HTTP request the engine makes to Roblox (from the page or its
  workers) is caught by `sw.js` and handed to the page. `host.js` sends it
  over Wisp with [epoxy](https://github.com/MercuryWorkshop/epoxy-transport),
  which terminates TLS in the browser, so the Wisp server never sees the
  session. Cookies live in a jar in `localStorage`.
- Game traffic is WebTransport straight to `*.qdmux.roblox.com`, not through
  Wisp.

## Files

| Path | Role |
|---|---|
| `webblox/index.html`, `host.css` | Host page. Every DOM id in it is looked up by `WasmPlayer.js`; keep them. |
| `webblox/host.js` | Relay (sw → epoxy → Wisp), cookie jar, session, launcher, engine boot. |
| `webblox/sw.js` | Cross-origin relay and GitHub Pages cross-origin isolation headers. |
| `scripts/build-pages.mjs` | Builds the static GitHub Pages directory. |
| `.github/workflows/pages.yml` | Downloads the engine and deploys GitHub Pages. |
| `server/blox.ts` | Bun static handler for local self-hosting. |
| `server.ts` | Standalone Bun server and `/wisp/` relay. |
| `scripts/fetch-webblox.mjs` | Downloads the engine from `setup.rbxcdn.com`. |

## Engine

```sh
bun run fetch:webblox                            # current production version
bun run fetch:webblox version-f807b21caba84809   # a specific upload
bun run build:pages                              # build docs/ after fetching and installing
```

## Signing in

Joining needs a `.ROBLOSECURITY` session. Paste the cookie in the sign-in prompt;
it stays in that browser's `localStorage` and is only sent to Roblox over TLS.
Using a modified client carries a small risk of an account warning from Roblox.
