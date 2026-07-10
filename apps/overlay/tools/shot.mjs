// Capture the overlay renderer via CDP and write a PNG. Run on photon.
//   node tools/shot.mjs [port] [outfile]
import WebSocket from "ws";
import { writeFileSync } from "node:fs";

const port = process.argv[2] ?? "9333";
const out = process.argv[3] ?? "/tmp/overlay-shot.png";

const targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
const page = targets.find((t) => t.type === "page");
if (!page) {
  console.error("no page target found");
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

await cmd("Page.enable");
const { data } = await cmd("Page.captureScreenshot", {
  format: "png",
  captureBeyondViewport: true,
});
writeFileSync(out, Buffer.from(data, "base64"));
console.log(`wrote ${out}`);
ws.close();
