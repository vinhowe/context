// Drive an Electron renderer over CDP: the sidebar (port 9334) or the overlay (9333). Run on
// photon from ~/dev/note-agent (the deploy scripts ship this file). No dependencies: Node 22's
// built-in WebSocket.
//
//   node --experimental-strip-types scripts/cdp.ts <port> [--target <hash|text>] <command> …
//     shot [out.png] [light|dark]    screenshot (optionally forcing a color scheme)
//     eval '<js expression>'         evaluate (promises awaited), print the value as JSON
//     keys <key> [key …]             e.g. keys Space h D Enter "<C-6>" "<D-Enter>"
//     type '<text>'                  insert text at the focus
//   --target picks a page by URL hash ("hud" → #hud) or substring; default: the page with no
//   hash (the sidebar itself, not a window of its own like #write), else the first that isn't
//   the HUD or DevTools. (Node 22.18+ strips types by default; drop the flag there.)
//   keys and type mark the page as driven, so the sidebar's usage counts for the next two
//   minutes say an agent made them (and the usage report leaves them out). While the sidebar is
//   in a private thread (the page marks <html data-private>), shot and eval refuse: nothing of
//   it is seen.

interface Target {
  type: string;
  url: string;
  webSocketDebuggerUrl: string;
}
interface Reply {
  id?: number;
  result?: unknown;
  error?: unknown;
}
type Params = Record<string, unknown>;

const argv = process.argv.slice(2);
const targetAt = argv.indexOf("--target");
const want = targetAt >= 0 ? argv.splice(targetAt, 2)[1] : undefined;
const [port = "9334", cmd, ...args] = argv;

function matches(t: Target): boolean {
  if (t.type !== "page" || t.url.startsWith("devtools")) return false;
  const hash = new URL(t.url).hash.slice(1);
  // By default the sidebar itself: not the HUD, nor a data: page.
  return want ? hash === want || t.url.includes(want) : hash !== "hud" && !t.url.startsWith("data:");
}

const targets = (await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json())) as Target[];
const bare = (t: Target): boolean => matches(t) && !new URL(t.url).hash;
const page = (want ? undefined : targets.find(bare)) ?? targets.find(matches);
if (!page) {
  console.error(`no page target${want ? ` matching ${want}` : ""} on port ${port}`);
  process.exit(1);
}
// A hidden window renders no frames, so a capture would wait forever: give up instead.
setTimeout(() => {
  console.error("timed out (is that window visible?)");
  process.exit(1);
}, 15000).unref();

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve);
  ws.addEventListener("error", reject);
});

let nextId = 1;
function call<T = Params>(method: string, params: Params = {}): Promise<T> {
  return new Promise((resolve) => {
    const id = nextId++;
    const onMessage = (e: MessageEvent) => {
      const m = JSON.parse(String(e.data)) as Reply;
      if (m.id !== id) return;
      ws.removeEventListener("message", onMessage);
      resolve((m.result ?? m.error) as T);
    };
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** [virtual key code, DOM key, DOM code, needs shift] */
type KeyDef = [number, string, string | undefined, boolean?];
const NAMED: Partial<Record<string, KeyDef>> = {
  Enter: [13, "Enter", "Enter"],
  Esc: [27, "Escape", "Escape"],
  Escape: [27, "Escape", "Escape"],
  Space: [32, " ", "Space"],
  Tab: [9, "Tab", "Tab"],
  Up: [38, "ArrowUp", "ArrowUp"],
  Down: [40, "ArrowDown", "ArrowDown"],
  BS: [8, "Backspace", "Backspace"],
  ":": [186, ":", "Semicolon", true],
  ";": [186, ";", "Semicolon"],
  "?": [191, "?", "Slash", true],
};
const ALT = 1;
const CTRL = 2;
const META = 4;
const SHIFT = 8;
const MODIFIER: Partial<Record<string, number>> = { A: ALT, C: CTRL, D: META, S: SHIFT };

function keyDef(key: string): KeyDef {
  const named = NAMED[key];
  if (named) return named;
  const up = key.toUpperCase();
  const code = /[a-z]/i.test(key) ? `Key${up}` : /\d/.test(key) ? `Digit${key}` : undefined;
  return [up.charCodeAt(0), key, code, /[A-Z]/.test(key)];
}

/** "<C-D-S-A-x>" → modifiers + key; anything else is a key on its own. */
function parse(spec: string): { key: string; mods: number } {
  const inner = /^<(.+)>$/.exec(spec)?.[1];
  if (!inner) return { key: spec, mods: 0 };
  const parts = inner.split("-");
  const key = parts.pop() ?? "";
  return { key, mods: parts.reduce((acc, p) => acc | (MODIFIER[p] ?? 0), 0) };
}

async function press(spec: string): Promise<void> {
  const parsed = parse(spec);
  const [vk, key, code, shift] = keyDef(parsed.key);
  const mods = parsed.mods | (shift ? SHIFT : 0);
  const printable = key.length === 1 && !(mods & (CTRL | META));
  const base = { modifiers: mods, key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
  const text = printable ? { text: key, unmodifiedText: key } : {};
  await call("Input.dispatchKeyEvent", { type: printable ? "keyDown" : "rawKeyDown", ...base, ...text });
  await call("Input.dispatchKeyEvent", { type: "keyUp", ...base });
  await sleep(60);
}

/** The page is in a private thread: say so, and look no further. */
async function isPrivate(): Promise<boolean> {
  const r = await call<{ result?: { value?: unknown } }>("Runtime.evaluate", {
    expression: "document.documentElement.hasAttribute('data-private')",
    returnByValue: true,
  });
  if (r.result?.value !== true) return false;
  console.error("refused: the sidebar is in a private thread (nothing of it is seen)");
  process.exitCode = 2;
  return true;
}

async function shot(out = "/tmp/cdp-shot.png", scheme?: string): Promise<void> {
  const { rmSync, writeFileSync } = await import("node:fs");
  rmSync(out, { force: true }); // a failed capture must not leave an old PNG behind
  if (await isPrivate()) return;
  if (scheme) await call("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] });
  await call("Page.enable");
  const { data } = await call<{ data: string }>("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
  });
  if (scheme) await call("Emulation.setEmulatedMedia", { features: [] });
  writeFileSync(out, Buffer.from(data, "base64"));
  console.log("wrote", out);
}

async function evaluate(expression = ""): Promise<void> {
  if (await isPrivate()) return;
  const r = await call<{ result?: { value?: unknown } }>("Runtime.evaluate", {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  console.log(JSON.stringify(r.result?.value ?? r, null, 1));
}

/** Input from here isn't the person's: the sidebar's usage counts say so (window.__usageDriven). */
async function driving(): Promise<void> {
  await call("Runtime.evaluate", { expression: "window.__usageDriven = Date.now()" });
}

const commands: Partial<Record<string, () => Promise<void>>> = {
  shot: () => shot(args[0], args[1]),
  eval: () => evaluate(args[0]),
  keys: async () => {
    await driving();
    for (const k of args) await press(k);
  },
  type: async () => {
    await driving();
    await call("Input.insertText", { text: args[0] ?? "" });
  },
};

const run = cmd ? commands[cmd] : undefined;
if (run) await run();
else {
  console.error(`unknown command: ${cmd ?? "(none)"} (shot | eval | keys | type)`);
  process.exitCode = 1;
}
ws.close();
