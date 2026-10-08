// The pedal box's page (main/box.ts shows it): a big input in the middle of a darkened screen. To
// name a task, type and ↵ (Esc leaves it unnamed); to go back to one, type to narrow the list,
// ↑↓ (or ⌃n ⌃p) to choose, ↵ to go. Plain HTML, nothing loaded: it has to be there at once.
export const BOX_PAGE = `<!doctype html><meta charset="utf-8"><style>
:root{color-scheme:light dark;--card:#fafafa;--fg:#171717;--muted:#737373;--sel:#e5e5e5}
@media (prefers-color-scheme:dark){:root{--card:#1c1c1c;--fg:#f5f5f5;--muted:#a3a3a3;--sel:#2e2e2e}}
html,body{margin:0;height:100%;background:rgb(0 0 0/.45);font:15px/1.4 -apple-system,system-ui,sans-serif;color:var(--fg)}
#card{position:absolute;left:50%;top:28%;transform:translateX(-50%);width:min(620px,80vw);background:var(--card);
border-radius:14px;box-shadow:0 20px 60px rgb(0 0 0/.4);overflow:hidden;border-top:6px solid var(--color,#888)}
#say{padding:14px 20px 0;font-size:12px;font-weight:600;color:var(--muted)}
input{all:unset;box-sizing:border-box;width:100%;padding:8px 20px 14px;font-size:28px;font-weight:600}
input::placeholder{color:var(--muted);opacity:.6}
#list{max-height:50vh;overflow:auto;padding:0 8px 8px}
.item{display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:8px}
.item.sel{background:var(--sel)}
.sw{width:12px;height:12px;border-radius:3px;flex:none}
.t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}
.d{flex:none;color:var(--muted);font-size:12px}
#hint{padding:0 20px 12px;font-size:12px;color:var(--muted)}
</style><div id="card"><div id="say"></div><input id="in" autocomplete="off" spellcheck="false">
<div id="list"></div><div id="hint"></div></div><script>
let show=null,sel=0,shown=[];
const $=(id)=>document.getElementById(id);
const has=(t,q)=>{t=t.toLowerCase();let i=0;for(const c of q.toLowerCase().replace(/\\s+/g,"")){i=t.indexOf(c,i);if(i<0)return false;i++}return true};
function draw(){const list=$("list");list.textContent="";if(show.kind!=="pick")return;
const q=$("in").value.trim();shown=show.items.filter((it)=>!q||has(it.title+" "+it.detail,q));
sel=Math.min(sel,Math.max(0,shown.length-1));
shown.forEach((it,i)=>{const row=document.createElement("div");row.className="item"+(i===sel?" sel":"");
const sw=document.createElement("span");sw.className="sw";sw.style.background=it.color;
const t=document.createElement("span");t.className="t";t.textContent=it.title;
const d=document.createElement("span");d.className="d";d.textContent=it.detail;
row.append(sw,t,d);row.onmousedown=(e)=>{e.preventDefault();box.answer(it.id)};list.append(row)});
if(!shown.length){const none=document.createElement("div");none.className="item";none.textContent="No task like that";list.append(none)}}
window.box.onShow((s)=>{show=s;sel=0;const name=s.kind==="name";
document.documentElement.style.setProperty("--color",name?s.color:"#888");
$("say").textContent=name?"Task name":"Back to";$("in").value="";
$("in").placeholder=name?"":"type to narrow";
$("hint").textContent=name?"↵ names it, Esc or the pedal again leaves it unnamed":"↑↓ to choose, ↵ to go back to it, the pedal again goes straight back, Esc to stay";
draw();$("in").focus()});
$("in").addEventListener("input",()=>{sel=0;draw()});
addEventListener("keydown",(e)=>{if(!show)return;const k=e.key;
if(k==="Escape"){e.preventDefault();box.answer(null);return}
if(k==="Enter"){e.preventDefault();const v=show.kind==="name"?$("in").value.trim():shown[sel]?.id;box.answer(v||null);return}
if(show.kind!=="pick")return;
const step=k==="ArrowDown"||(e.ctrlKey&&k==="n")?1:k==="ArrowUp"||(e.ctrlKey&&k==="p")?-1:0;
if(step&&shown.length){e.preventDefault();sel=(sel+step+shown.length)%shown.length;draw()}});
addEventListener("mousedown",(e)=>{if(!$("card").contains(e.target))box.answer(null)});
</script>`;
