// The pedal box's page (main/box.ts shows it): a compact panel at the bottom of the display, just
// above the tasks' row, so the screen stays in view. To name a task, type and ↵ (Esc leaves it
// unnamed); to go back to one, type to narrow the list, ↑↓ (or ⌃n ⌃p) to choose, ↵ to go. The
// chosen task replays over the desktop above it, each shot around the pointer where it was taken
// (replay.ts), its top windows on a line under the list. Plain HTML, nothing loaded: it has to be
// there at once.
import { REPLAY_CSS, REPLAY_JS } from "./replay.js";

export const BOX_PAGE = `<!doctype html><meta charset="utf-8"><style>
:root{color-scheme:light dark;--card:#fafafa;--fg:#171717;--muted:#737373;--sel:#e5e5e5}
@media (prefers-color-scheme:dark){:root{--card:#1c1c1e;--fg:#f5f5f5;--muted:#a3a3a3;--sel:#2e2e30}}
html,body{margin:0;height:100%;background:transparent;font:14px/1.4 -apple-system,system-ui,sans-serif;color:var(--fg);
-webkit-font-smoothing:antialiased}
${REPLAY_CSS}
#card{position:fixed;z-index:3;left:50%;bottom:52px;transform:translateX(-50%);width:min(560px,90vw);background:var(--card);
border-radius:12px;box-shadow:0 12px 40px rgb(0 0 0/.45),0 0 0 1px rgb(255 255 255/.08);overflow:hidden;border-top:4px solid var(--color,#888)}
#say{padding:10px 14px 0;font-size:11px;font-weight:600;color:var(--muted)}
input{all:unset;box-sizing:border-box;width:100%;padding:4px 14px 10px;font-size:20px;font-weight:600}
input::placeholder{color:var(--muted);opacity:.6}
#list{max-height:240px;overflow:auto;padding:0 6px 6px}
.item{display:flex;align-items:center;gap:9px;padding:5px 10px;border-radius:7px}
.item.sel{background:var(--sel)}
.sw{width:9px;height:9px;border-radius:50%;flex:none}
.t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}
.d{flex:none;color:var(--muted);font-size:11px}
#win{padding:0 14px 6px;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#win:empty{display:none}
#hint{padding:0 14px 10px;font-size:11px;color:var(--muted)}
</style><img class="rp"><img class="rp"><div id="card"><div id="say"></div>
<input id="in" autocomplete="off" spellcheck="false"><div id="list"></div><div id="win"></div><div id="hint"></div></div><script>
${REPLAY_JS}
let show=null,sel=0,shown=[],asked=0,origin={x:0,y:0};
const $=(id)=>document.getElementById(id);
const has=(t,q)=>{t=t.toLowerCase();let i=0;for(const c of q.toLowerCase().replace(/\\s+/g,"")){i=t.indexOf(c,i);if(i<0)return false;i++}return true};
const mins=(ms)=>ms<60000?Math.round(ms/1000)+"s":Math.round(ms/60000)+"m";
function preview(){const it=shown[sel];rpStop();$("win").textContent="";if(!it)return;const n=++asked;
box.preview(it.spans).then((p)=>{if(n!==asked||!p)return;
$("win").textContent=p.windows.map((w)=>(w.title&&w.title!==w.app?w.app+", "+w.title:w.app)+" "+mins(w.ms)).join(",  ")
||(p.near.length?"":"No shots of this one to replay");rpPlay(p.near,it.color,origin)})}
function draw(){const list=$("list");list.textContent="";if(show.kind!=="pick")return;
const q=$("in").value.trim();shown=show.items.filter((it)=>!q||has(it.title+" "+it.detail,q));
sel=Math.min(sel,Math.max(0,shown.length-1));
shown.forEach((it,i)=>{const row=document.createElement("div");row.className="item"+(i===sel?" sel":"");
const sw=document.createElement("span");sw.className="sw";sw.style.background=it.color;
const t=document.createElement("span");t.className="t";t.textContent=it.title;
const d=document.createElement("span");d.className="d";d.textContent=it.detail;
row.append(sw,t,d);row.onmousedown=(e)=>{e.preventDefault();box.answer(it.id)};
row.onmouseenter=()=>{if(sel!==i){sel=i;draw()}};list.append(row)});
if(!shown.length){const none=document.createElement("div");none.className="item";none.textContent="No task like that";list.append(none)}
list.children[sel]?.scrollIntoView({block:"nearest"});preview()}
window.box.onShow((s,o)=>{show=s;origin=o;sel=0;const name=s.kind==="name";rpStop();$("win").textContent="";
document.documentElement.style.setProperty("--color",name?s.color:"#888");
$("say").textContent=name?"Task name":"Back to";$("in").value="";
$("in").placeholder=name?"":"type to narrow";
$("hint").textContent=name?"↵ names it, Esc or the pedal again leaves it unnamed":"↑↓ to choose, ↵ to go back to it, the pedal again leaves tasks, Esc to stay";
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
