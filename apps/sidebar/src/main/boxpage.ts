// The pedal box's page (main/box.ts shows it): a big input in the middle of a darkened screen. To
// name a task, type and ↵ (Esc leaves it unnamed); to go back to one, type to narrow the list,
// ↑↓ (or ⌃n ⌃p) to choose, ↵ to go. Choosing replays the task over the darkened screen, each shot
// around the pointer where it was taken, framed in the task's color (where you were looking), and
// previews it beside the list: the last shot whole (how you left it) and the windows most in
// front. Plain HTML, nothing loaded: it has to be there at once.
export const BOX_PAGE = `<!doctype html><meta charset="utf-8"><style>
:root{color-scheme:light dark;--card:#fafafa;--fg:#171717;--muted:#737373;--sel:#e5e5e5;--well:#e5e5e5}
@media (prefers-color-scheme:dark){:root{--card:#1c1c1c;--fg:#f5f5f5;--muted:#a3a3a3;--sel:#2e2e2e;--well:#111}}
html,body{margin:0;height:100%;background:rgb(0 0 0/.45);font:15px/1.4 -apple-system,system-ui,sans-serif;color:var(--fg)}
#replay{position:fixed;display:none;pointer-events:none;border-radius:6px;z-index:0}
#card{position:absolute;z-index:1;left:50%;top:22%;transform:translateX(-50%);width:min(620px,80vw);background:var(--card);
border-radius:14px;box-shadow:0 20px 60px rgb(0 0 0/.4);overflow:hidden;border-top:6px solid var(--color,#888)}
#card.pick{width:min(1080px,92vw)}
#wrap{display:flex;align-items:flex-start}#left{flex:1;min-width:0}
#say{padding:14px 20px 0;font-size:12px;font-weight:600;color:var(--muted)}
input{all:unset;box-sizing:border-box;width:100%;padding:8px 20px 14px;font-size:28px;font-weight:600}
input::placeholder{color:var(--muted);opacity:.6}
#list{max-height:56vh;overflow:auto;padding:0 8px 8px}
.item{display:flex;align-items:center;gap:10px;padding:7px 12px;border-radius:8px}
.item.sel{background:var(--sel)}
.sw{width:12px;height:12px;border-radius:3px;flex:none}
.t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:600}
.d{flex:none;color:var(--muted);font-size:12px}
#hint{padding:0 20px 12px;font-size:12px;color:var(--muted)}
#pv{display:none;width:440px;flex:none;padding:16px 16px 16px 0}.pick #pv{display:block}
#pv img{display:block;width:100%;border-radius:8px;background:var(--well);object-fit:cover}
#last{aspect-ratio:16/9}
#pv .w{font-size:12px;color:var(--muted);margin-top:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pv .none{font-size:12px;color:var(--muted);padding:40px 0;text-align:center}
</style><img id="replay"><div id="card"><div id="wrap"><div id="left"><div id="say"></div>
<input id="in" autocomplete="off" spellcheck="false"><div id="list"></div><div id="hint"></div></div>
<div id="pv"></div></div></div><script>
let show=null,sel=0,shown=[],frames=[],frame=0,flipTimer=0,asked=0,color="#888";
const $=(id)=>document.getElementById(id);
const has=(t,q)=>{t=t.toLowerCase();let i=0;for(const c of q.toLowerCase().replace(/\\s+/g,"")){i=t.indexOf(c,i);if(i<0)return false;i++}return true};
const mins=(ms)=>ms<60000?Math.round(ms/1000)+"s":Math.round(ms/60000)+"m";
function flip(){clearTimeout(flipTimer);const img=$("replay");if(!frames.length){img.style.display="none";return}
const f=frames[frame];img.src=f.src;Object.assign(img.style,{left:f.x+"px",top:f.y+"px",width:f.w+"px",height:f.h+"px",display:"block",
boxShadow:"0 0 0 3px "+color+",0 18px 50px "+color+"99,0 4px 16px rgb(0 0 0/.5)"});
const end=frame===frames.length-1;frame=end?0:frame+1;flipTimer=setTimeout(flip,end?1200:250)}
function preview(){const pv=$("pv");const it=shown[sel];clearTimeout(flipTimer);frames=[];flip();
if(!it){pv.textContent="";return}const n=++asked;color=it.color;
box.preview(it.spans).then((p)=>{if(n!==asked||!p)return;pv.textContent="";
if(!p.near.length&&!p.last){const none=document.createElement("div");none.className="none";
none.textContent="No screenshots of this one";pv.append(none)}
if(p.last){const l=document.createElement("img");l.id="last";l.src=p.last;pv.append(l)}
for(const w of p.windows){const d=document.createElement("div");d.className="w";
d.textContent=(w.title&&w.title!==w.app?w.app+", "+w.title:w.app)+"  "+mins(w.ms);pv.append(d)}
frames=p.near;frame=0;flip()})}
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
window.box.onShow((s)=>{show=s;sel=0;const name=s.kind==="name";$("card").className=name?"":"pick";
document.documentElement.style.setProperty("--color",name?s.color:"#888");
$("say").textContent=name?"Task name":"Back to";$("in").value="";
$("in").placeholder=name?"":"type to narrow";
$("hint").textContent=name?"↵ names it, Esc or the pedal again leaves it unnamed":"↑↓ to choose, ↵ to go back to it, the pedal again leaves tasks, Esc to stay";
$("pv").textContent="";frames=[];flip();draw();$("in").focus()});
$("in").addEventListener("input",()=>{sel=0;draw()});
addEventListener("keydown",(e)=>{if(!show)return;const k=e.key;
if(k==="Escape"){e.preventDefault();box.answer(null);return}
if(k==="Enter"){e.preventDefault();const v=show.kind==="name"?$("in").value.trim():shown[sel]?.id;box.answer(v||null);return}
if(show.kind!=="pick")return;
const step=k==="ArrowDown"||(e.ctrlKey&&k==="n")?1:k==="ArrowUp"||(e.ctrlKey&&k==="p")?-1:0;
if(step&&shown.length){e.preventDefault();sel=(sel+step+shown.length)%shown.length;draw()}});
addEventListener("mousedown",(e)=>{if(!$("card").contains(e.target))box.answer(null)});
</script>`;
