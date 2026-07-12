// Type queries into the overlay via CDP and Cmd+Enter each, then screenshot. Run on photon.
//   node tools/drive.mjs <port> <outPng> <query1> [query2 ...]
import WebSocket from "ws";
import { writeFileSync } from "node:fs";

const port = process.argv[2] ?? "9333";
const out = process.argv[3];
const texts = process.argv.slice(4);

const targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });

let nextId = 1;
function cmd(method, params = {}) {
  return new Promise((resolve) => {
    const id = nextId++;
    const onMsg = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.id === id) { ws.off("message", onMsg); resolve(m.result); }
    };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await cmd("Runtime.enable");
await cmd("Page.enable");
await cmd("Runtime.evaluate", { expression: `document.querySelector('.cm-content')?.focus()` });
await sleep(150);

for (const t of texts) {
  await cmd("Input.insertText", { text: t });
  await sleep(200);
  for (const type of ["keyDown", "keyUp"]) {
    await cmd("Input.dispatchKeyEvent", {
      type, modifiers: 4, key: "Enter", code: "Enter",
      windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
    });
  }
  await sleep(400);
}

if (out) {
  const { data } = await cmd("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
  writeFileSync(out, Buffer.from(data, "base64"));
  console.log("wrote", out);
}
ws.close();
