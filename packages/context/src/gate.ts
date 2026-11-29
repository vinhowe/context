// A gated site (gating.ts) stays covered until Context's side panel is open in its window (the
// user's word): the threads you'd rather be in, beside the feed. The cover has a button that opens
// it; the toolbar icon does too.
const CSS = `:host{all:initial}
.gate{position:fixed;inset:0;z-index:2147483647;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;
background:#fff;color:#18181b;font:500 15px/1.4 -apple-system,system-ui,sans-serif}
@media (prefers-color-scheme:dark){.gate{background:#000;color:#f4f4f5}}
.gate[hidden]{display:none}
button{font:600 14px/1 -apple-system,system-ui,sans-serif;padding:9px 16px;border-radius:8px;cursor:pointer;
border:1px solid currentColor;background:transparent;color:inherit}
small{opacity:.6;font-size:12px}`;

/** The cover: shown or not, and taken off. `open`: asks for the panel (true if it opened). */
export function gate(app: string, open: () => Promise<boolean>): { show: (on: boolean) => void; remove: () => void } {
  const host = document.createElement("context-gate");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const div = document.createElement("div");
  div.className = "gate";
  div.hidden = true;
  const words = document.createElement("div");
  words.textContent = `Open the side panel to use ${app}`;
  const button = document.createElement("button");
  button.textContent = "Open the side panel";
  const hint = document.createElement("small");
  button.addEventListener("click", () => {
    void open().then((ok) => {
      if (!ok) hint.textContent = "Chrome wouldn't open it from here: click Context's icon in the toolbar";
    });
  });
  div.append(words, button, hint);
  root.append(style, div);
  document.documentElement.append(host);
  return {
    show: (on) => {
      div.hidden = !on;
    },
    remove: () => {
      host.remove();
    },
  };
}
