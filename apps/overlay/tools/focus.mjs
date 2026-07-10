// Focus a session in the overlay (via the dev store hook) and screenshot it.
//   node tools/focus.mjs [port] [runId|latest] [outfile]
import WebSocket from "ws";
import { writeFileSync } from "node:fs";

const port = process.argv[2] ?? "9333";
const which = process.argv[3] ?? "latest";
const out = process.argv[4] ?? "/tmp/overlay-shot.png";

const targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.on("open", res);
  ws.on("error", rej);
});

let id = 1;
function cmd(method, params = {}) {
  return new Promise((resolve) => {
    const i = id++;
    const onMsg = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.id === i) {
        ws.off("message", onMsg);
        resolve(m.result);
      }
    };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ id: i, method, params }));
  });
}

const picked = await cmd("Runtime.evaluate", {
  returnByValue: true,
  expression: `(() => {
    const s = window.__noteAgentStore;
    if (!s) return "no-store";
    const id = ${JSON.stringify(which)} === "latest" ? s.order[s.order.length - 1] : ${JSON.stringify(which)};
    s.activeId = id;
    return id + " | runs=" + s.order.length;
  })()`,
});
console.log("focused:", picked?.result?.value);

await new Promise((r) => setTimeout(r, 600));
await cmd("Page.enable");
const { data } = await cmd("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
writeFileSync(out, Buffer.from(data, "base64"));
console.log(`wrote ${out}`);
process.exit(0);
