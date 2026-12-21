import { cp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "docs");
const blox = join(out, "blox");
const engine = join(root, "vendor", "webblox", "engine");

if (!existsSync(join(engine, "WasmPlayer.js")) || !existsSync(join(engine, "WebClient.wasm"))) {
  throw new Error("Missing engine files. Run `bun run fetch:webblox` before `bun run build:pages`");
}

await rm(out, { recursive: true, force: true });
await mkdir(blox, { recursive: true });
await cp(join(root, "webblox"), blox, { recursive: true });
await cp(engine, join(blox, "engine"), { recursive: true });

const epoxyCandidates = [
  join(root, "node_modules", "@mercuryworkshop", "epoxy-transport", "dist", "index.mjs"),
  join(root, "node_modules", "@mercuryworkshop", "epoxy-transport", "dist", "index.js")
];
const epoxy = epoxyCandidates.find(existsSync);
if (!epoxy) throw new Error("Could not find the epoxy transport bundle under node_modules");
await cp(epoxy, join(blox, "epoxy.mjs"));

const wisp = process.env.WISP_URL?.trim() ?? "";
if (wisp && !/^wss?:\/\//i.test(wisp)) {
  throw new Error("WISP_URL must be a ws:// or wss:// WebSocket URL");
}

const indexPath = join(blox, "index.html");
const index = (await readFile(indexPath, "utf8")).replaceAll("__WISP_URL__", wisp);
await writeFile(indexPath, index);

await writeFile(join(out, ".nojekyll"), "");
await writeFile(join(out, "index.html"), "<!doctype html><meta charset=\"utf-8\"><meta http-equiv=\"refresh\" content=\"0; url=./blox/\"><script>location.replace('./blox/')</script>");
console.log(`Built GitHub Pages site at ${out}${wisp ? " with a configured Wisp URL" : " (configure WISP_URL for networking)"}`);
