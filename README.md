# webblox-built

Roblox's official browser client (binary type `WebClientApp`, an Emscripten
build) running on your own server, already built. Drop it into your site or
run it as-is.

Roblox's engine files are **not** in this repo. `bun run fetch:webblox` pulls
them straight from Roblox's CDN.

> Prefer having your agent build it from scratch? See
> [x8rr/webblox](https://github.com/x8rr/webblox).

## GitHub Pages with Cloudflare Workers

The GitHub Actions workflow builds and deploys the static site to
`https://<user>.github.io/<repo>/`. The root page redirects to `/blox/`.
Pages hosts the static app; a Cloudflare Worker provides the Wisp WebSocket
relay used for Roblox API and CDN traffic.

### Deploy the Worker from Cloudflare's dashboard

1. In Cloudflare, open **Workers & Pages → Create application → Workers →
   Import a repository**. Connect GitHub and allow Cloudflare's Workers & Pages
   app to access `ItsTheif1/webblox-built-fork`.
2. Select the `main` branch. Keep the root directory `/`, leave the build
   command blank, and use `npx wrangler deploy` as the deploy command. The
   repository's `wrangler.toml` configures the entry point. Deploy the Worker.
3. Copy the `workers.dev` URL Cloudflare shows for `webblox-wisp-relay`.
   The relay URL to use is that hostname with `wss://` and `/wisp/`, for example
   `wss://webblox-wisp-relay.<your-account-subdomain>.workers.dev/wisp/`.
4. In GitHub, open **Actions → Deploy to GitHub Pages → Run workflow** and paste
   the relay URL into the optional **Cloudflare Worker WebSocket URL** input.
   The workflow embeds it in the Pages build. Alternatively, set the Actions
   variable `WISP_URL` and leave the input blank.

The Worker only accepts WebSocket requests from
`https://itstheif1.github.io` and only opens TCP connections to Roblox domains
on port 443. It caps a Worker session at 16 simultaneous streams to bound
memory use. Cloudflare Workers allow up to six outbound connections to be in
initial connection setup at once; additional connection attempts are queued by
the runtime, while established sockets continue to run. Cloudflare account and
Workers plan limits still apply. If you use a custom Pages domain, change
`PAGES_ORIGIN` in `cloudflare/worker.js` to that exact origin, redeploy, and
then rerun the Pages workflow.

You can also deploy from a terminal in the repository with
`npx wrangler login && npx wrangler deploy`.

GitHub Pages also uses a service worker to add the cross-origin isolation
headers required for `SharedArrayBuffer`. A truly standalone one-file HTML
cannot replace this setup: the client requires a service worker, a large Wasm
engine, and a WebSocket relay. The repository root HTML is only a redirect to
the app.

## Quick start

Needs [Bun](https://bun.sh) and Node 18+ (for the fetch script).

```sh
bun install
bun run fetch:webblox   # downloads the engine into vendor/webblox/engine/
bun start               # http://127.0.0.1:8080/blox/ (includes its own Wisp relay)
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
| `server.ts` | Standalone Bun server and restricted `/wisp/` relay. |
| `cloudflare/worker.js`, `cloudflare/wisp-session.js`, `wrangler.toml` | Cloudflare Workers Wisp relay. |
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
