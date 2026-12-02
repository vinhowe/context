export interface PickerItem {
  readonly kind: "tab" | "window" | "screen";
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly thumb: string;
}

const PICKER_CSS = `
  *{box-sizing:border-box;margin:0;padding:0}
  body{background:#171717;color:#e5e5e5;font:12px/1.4 -apple-system,sans-serif;display:flex;flex-direction:column;height:100vh}
  .head{padding:14px 16px 0;border-bottom:1px solid #2b2b2b}
  h3{font-size:14px;font-weight:600;margin-bottom:10px}
  .tabs{display:flex;gap:4px}
  .tab{padding:7px 12px;border:none;background:transparent;color:#a3a3a3;cursor:pointer;border-bottom:2px solid transparent;font-size:12px}
  .tab.active{color:#fafafa;border-bottom-color:#fafafa}
  .body{flex:1;overflow:auto;padding:14px 16px}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(185px,1fr));gap:10px}
  .card{border:1px solid #303030;border-radius:8px;background:#202020;padding:8px;cursor:pointer;text-align:left;color:#e5e5e5;display:flex;flex-direction:column;gap:5px}
  .card:hover{border-color:#525252;background:#272727}
  .card.sel{border-color:#fafafa;background:#2d2d2d}
  .thumb{width:100%;height:102px;object-fit:contain;background:#0e0e0e;border-radius:4px}
  .name{font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .sub{font-size:11px;color:#8a8a8a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .empty{color:#8a8a8a;padding:24px 8px;text-align:center}
  .foot{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-top:1px solid #2b2b2b;background:#1b1b1b}
  .audio{display:flex;align-items:center;gap:6px;color:#d4d4d4;cursor:pointer}
  .audio.hidden{visibility:hidden}
  .btns{display:flex;gap:8px}
  button.act{padding:6px 14px;border-radius:6px;border:1px solid #3d3d3d;background:#262626;color:#e5e5e5;cursor:pointer;font-size:12px}
  button.act.primary{background:#e5e5e5;color:#141414;border-color:#e5e5e5;font-weight:600}
  button.act:disabled{opacity:0.4;cursor:default}
`;

const PICKER_SCRIPT = `
  const grid = document.getElementById("grid");
  const shareBtn = document.getElementById("share");
  const audioWrap = document.getElementById("audio-wrap");
  const audioCb = document.getElementById("audio");
  const tabBtns = [...document.querySelectorAll(".tab")];
  let activeKind = "tab";
  let selected = null;
  const emit = (payload) => { document.title = "PICK:" + JSON.stringify(payload); };
  const updateCounts = () => {
    for (const b of tabBtns) {
      const k = b.dataset.kind;
      const n = items.filter((i) => i.kind === k).length;
      const label = k === "tab" ? "Browser Tab" : k === "window" ? "Window" : "Entire Screen";
      b.textContent = label + " (" + n + ")";
    }
  };
  const render = () => {
    const list = items.filter((i) => i.kind === activeKind);
    audioWrap.classList.toggle("hidden", activeKind !== "tab");
    if (!list.some((i) => selected && i.kind === selected.kind && i.id === selected.id)) {
      selected = list[0] || null;
    }
    shareBtn.disabled = !selected;
    grid.replaceChildren();
    if (list.length === 0) {
      const d = document.createElement("div");
      d.className = "empty";
      d.textContent = activeKind === "tab" ? "No open tabs." : (desktopError || "No sources available.");
      grid.appendChild(d);
      return;
    }
    for (const item of list) {
      const card = document.createElement("button");
      card.className = "card" + (selected && selected.kind === item.kind && selected.id === item.id ? " sel" : "");
      if (item.thumb) {
        const img = document.createElement("img");
        img.className = "thumb";
        img.src = item.thumb;
        card.appendChild(img);
      }
      const name = document.createElement("div");
      name.className = "name";
      name.textContent = item.name;
      const sub = document.createElement("div");
      sub.className = "sub";
      sub.textContent = item.subtitle;
      card.append(name, sub);
      card.onclick = () => { selected = item; render(); };
      card.ondblclick = () => emit({ kind: item.kind, id: item.id, audio: audioCb.checked });
      grid.appendChild(card);
    }
  };
  for (const b of tabBtns) {
    b.onclick = () => {
      activeKind = b.dataset.kind;
      for (const x of tabBtns) x.classList.toggle("active", x === b);
      render();
    };
  }
  shareBtn.onclick = () => { if (selected) emit({ kind: selected.kind, id: selected.id, audio: audioCb.checked }); };
  document.getElementById("cancel").onclick = () => emit(null);
  updateCounts();
  render();
`;

export function buildPickerHtml(items: readonly PickerItem[], desktopError: string): string {
  const data = JSON.stringify({ items, desktopError }).replace(/</g, "\\u003c");
  return `<!doctype html><html><head><meta charset="utf-8"><style>${PICKER_CSS}</style></head><body>
    <div class="head">
      <h3>Choose what to share</h3>
      <div class="tabs">
        <button class="tab active" data-kind="tab">Browser Tab</button>
        <button class="tab" data-kind="window">Window</button>
        <button class="tab" data-kind="screen">Entire Screen</button>
      </div>
    </div>
    <div class="body"><div id="grid" class="grid"></div></div>
    <div class="foot">
      <label id="audio-wrap" class="audio"><input id="audio" type="checkbox" checked /> Also share tab audio</label>
      <div class="btns">
        <button id="cancel" class="act">Cancel</button>
        <button id="share" class="act primary" disabled>Share</button>
      </div>
    </div>
    <script>const { items, desktopError } = ${data};${PICKER_SCRIPT}</script>
  </body></html>`;
}
