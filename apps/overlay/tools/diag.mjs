// Attach to the overlay via CDP, type text, press Cmd+Enter, capture any exception.
//   node tools/diag.mjs [port]
import WebSocket from "ws";

const port = process.argv[2] ?? "9333";
const targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
const page = targets.find((t) => t.type === "page");
if (!page) {
  console.error("no page target");
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.on("open", res);
  ws.on("error", rej);
});

let id = 1;
const send = (method, params = {}) => {
  const i = id++;
  ws.send(JSON.stringify({ id: i, method, params }));
  return i;
};

ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.method === "Runtime.exceptionThrown") {
    const d = m.params.exceptionDetails;
    console.log("EXCEPTION:", d.exception?.description ?? d.text);
  }
  if (m.method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(m.params.type)) {
    console.log(
      `CONSOLE.${m.params.type.toUpperCase()}:`,
      m.params.args.map((a) => a.value ?? a.description ?? "").join(" "),
    );
  }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

send("Runtime.enable");
send("Log.enable");
send("Page.enable");
await sleep(300);

// Type into the editor, then submit with Cmd+Enter.
send("Input.insertText", { text: "cdp smoke test capture" });
await sleep(200);
send("Input.dispatchKeyEvent", {
  type: "keyDown", modifiers: 4, key: "Enter", code: "Enter",
  windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
});
send("Input.dispatchKeyEvent", {
  type: "keyUp", modifiers: 4, key: "Enter", code: "Enter",
  windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
});
await sleep(1800);
console.log("done");
process.exit(0);
