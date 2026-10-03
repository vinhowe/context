// Drive the sidebar renderer over CDP (run on photon; the app listens on SIDEBAR_DEBUG_PORT).
//   node tools/cdp.mjs <port> shot <out.png>
//   node tools/cdp.mjs <port> eval '<js expression>'
//   node tools/cdp.mjs <port> keys <key> [key …]     e.g. keys Space P h D Enter  |  "<C-6>"  "<D-Enter>"
//   node tools/cdp.mjs <port> type '<text>'
import WebSocket from "ws";
import { rmSync, writeFileSync } from "node:fs";

const [port = "9334", cmd, ...args] = process.argv.slice(2);
const targets = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
const page = targets.find((t) => t.type === "page" && !t.url.startsWith("devtools"));
if (!page) {
  console.error("no page target");
  process.exit(1);
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((res, rej) => (ws.on("open", res), ws.on("error", rej)));
let nextId = 1;
const call = (method, params = {}) =>
  new Promise((resolve) => {
    const id = nextId++;
    const onMsg = (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.id === id) ws.off("message", onMsg), resolve(m.result ?? m.error);
    };
    ws.on("message", onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => (console.error("timeout"), process.exit(1)), 15000).unref();

const NAMED = {
  Enter: [13, "Enter", "Enter"], Esc: [27, "Escape", "Escape"], Escape: [27, "Escape", "Escape"],
  Space: [32, " ", "Space"], Tab: [9, "Tab", "Tab"], Up: [38, "ArrowUp", "ArrowUp"], Down: [40, "ArrowDown", "ArrowDown"],
  BS: [8, "Backspace", "Backspace"],
};
// "<C-D-S-A-x>" → modifiers; bare single chars type themselves.
async function press(spec) {
  let mods = 0;
  let key = spec;
  const m = /^<(.+)>$/.exec(spec);
  if (m) {
    const parts = m[1].split("-");
    key = parts.pop();
    for (const p of parts) mods |= { A: 1, C: 2, D: 4, S: 8 }[p] ?? 0;
  }
  let code, keyName, vk;
  if (NAMED[key]) [vk, keyName, code] = NAMED[key];
  else {
    keyName = key;
    const up = key.toUpperCase();
    vk = up.charCodeAt(0);
    code = /[a-z]/i.test(key) ? `Key${up}` : /\d/.test(key) ? `Digit${key}` : undefined;
    if (key === ":") (vk = 186), (code = "Semicolon");
    if (key === ";") (vk = 186), (code = "Semicolon");
    if (key === "?") (vk = 191), (code = "Slash");
    if (/[A-Z]/.test(key) || key === ":" || key === "?") mods |= 8;
  }
  const printable = keyName.length === 1 && !(mods & 6);
  await call("Input.dispatchKeyEvent", {
    type: printable ? "keyDown" : "rawKeyDown", modifiers: mods, key: keyName, code,
    windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk, ...(printable ? { text: keyName, unmodifiedText: keyName } : {}),
  });
  await call("Input.dispatchKeyEvent", { type: "keyUp", modifiers: mods, key: keyName, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  await sleep(60);
}

if (cmd === "shot") {
  const out = args[0] ?? "/tmp/sidebar-shot.png";
  // Optional: force a color scheme (light|dark) for this shot only.
  if (args[1]) await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: args[1] }] });
  rmSync(out, { force: true });
  await call("Page.enable");
  // The real window is transparent over native vibrancy (which CDP can't see); paint the
  // theme's base so screenshots read like the app.
  const dark = (await call("Runtime.evaluate", { expression: "matchMedia('(prefers-color-scheme: dark)').matches", returnByValue: true })).result?.value;
  const bg = dark ? "#1e1e21" : "#f6f6f8";
  await call("Runtime.evaluate", { expression: `document.documentElement.style.background = "${bg}"` });
  await sleep(120);
  const { data } = await call("Page.captureScreenshot", { format: "png" });
  await call("Runtime.evaluate", { expression: `document.documentElement.style.background = ""` });
  if (args[1]) await call("Emulation.setEmulatedMedia", { features: [] });
  writeFileSync(out, Buffer.from(data, "base64"));
  console.log("wrote", out);
} else if (cmd === "eval") {
  const r = await call("Runtime.evaluate", { expression: args[0], awaitPromise: true, returnByValue: true });
  console.log(JSON.stringify(r.result?.value ?? r, null, 1));
} else if (cmd === "keys") {
  for (const k of args) await press(k);
} else if (cmd === "type") {
  await call("Input.insertText", { text: args[0] });
}
ws.close();
