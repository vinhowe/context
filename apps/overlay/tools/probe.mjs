// Interrogate the renderer over CDP: are the bridge methods functions?
//   node tools/probe.mjs [port]
import WebSocket from "ws";

const port = process.argv[2] ?? "9333";
const targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.on("open", res);
  ws.on("error", rej);
});

let id = 1;
function evaluate(expression) {
  return new Promise((resolve) => {
    const i = id++;
    const onMsg = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.id === i) {
        ws.off("message", onMsg);
        resolve(m.result?.result?.value);
      }
    };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ id: i, method: "Runtime.evaluate", params: { expression, returnByValue: true } }));
  });
}

const report = await evaluate(`JSON.stringify({
  noteAgent: typeof window.noteAgent,
  submit: typeof window.noteAgent?.submit,
  resize: typeof window.noteAgent?.resize,
  hide: typeof window.noteAgent?.hide,
  onShown: typeof window.noteAgent?.onShown,
  onServerMessage: typeof window.noteAgent?.onServerMessage,
})`);
console.log("API surface:", report);

// Fire a real submit to a scratch note (not the daily note) to exercise the full
// overlay -> ipc -> main -> server path where the bufferUtil error lived.
const callResult = await evaluate(`(() => {
  try {
    window.noteAgent.submit("overlay end-to-end smoke test", { kind: "path", path: "_overlay-smoke.md" });
    return "submit-called";
  } catch (e) { return "submit-threw: " + (e && e.message); }
})()`);
console.log("submit:", callResult);

process.exit(0);
