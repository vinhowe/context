import WebSocket from "ws";
const port = process.argv[2] ?? "9333";
const t = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json());
const page = t.find((x) => x.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.on("open", r));
let id = 1;
const ev = (expr) =>
  new Promise((res) => {
    const i = id++;
    const h = (m) => {
      const d = JSON.parse(m);
      if (d.id === i) {
        ws.off("message", h);
        res(d.result.result.value);
      }
    };
    ws.on("message", h);
    ws.send(JSON.stringify({ id: i, method: "Runtime.evaluate", params: { expression: expr, returnByValue: true } }));
  });
const r = await ev(
  `JSON.stringify({
     winInner: window.innerHeight,
     appH: document.getElementById('app').getBoundingClientRect().height,
     shellH: document.querySelector('#app > div').getBoundingClientRect().height
   })`,
);
console.log(r);
process.exit(0);
