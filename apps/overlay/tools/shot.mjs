// Capture one window's renderer via CDP and write a PNG. Run on photon.
//   node tools/shot.mjs [port] [outfile] [overlay|hud]
// Page.captureScreenshot is the page's own compositor output — never the desktop behind it
// (and not the native vibrancy either; that's drawn by macOS, outside Chromium).
import WebSocket from "ws";
import { rmSync, writeFileSync } from "node:fs";

const port = process.argv[2] ?? "9333";
const out = process.argv[3] ?? "/tmp/overlay-shot.png";
const which = process.argv[4] ?? "overlay";
// Clear any previous shot so a failed capture can't leave a stale PNG to be mistaken for this one.
rmSync(out, { force: true });

// Both windows load the same index.html; the HUD is told apart by its #hud hash.
const targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
const isHud = (t) => new URL(t.url).hash === "#hud";
const page = targets.find((t) => t.type === "page" && (which === "hud" ? isHud(t) : !isHud(t)));
if (!page) {
  console.error(`no ${which} page target found`);
  process.exit(1);
}

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.on("open", res);
  ws.on("error", rej);
});

let nextId = 1;
function cmd(method, params = {}) {
  return new Promise((resolve) => {
    const id = nextId++;
    const onMsg = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.id === id) {
        ws.off("message", onMsg);
        resolve(m.result);
      }
    };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

// A hidden window produces no frames, so the capture would wait forever — bail instead.
setTimeout(() => {
  console.error(`timed out capturing ${which} — is that window visible?`);
  process.exit(1);
}, 5000).unref();

await cmd("Page.enable");
const { data } = await cmd("Page.captureScreenshot", {
  format: "png",
  captureBeyondViewport: true,
});
writeFileSync(out, Buffer.from(data, "base64"));
console.log(`wrote ${out}`);
ws.close();
