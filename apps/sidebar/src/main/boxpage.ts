// The pedal box's page (main/box.ts shows it): a panel at the bottom of the display, just above
// the tasks' row, so the screen stays in view; its input is at the bottom, so it never moves as
// the list narrows. To name a task, type and ↵ (Esc leaves it unnamed); to go back to one, type to
// narrow the list, which grows upward from the input, the last task nearest it: ↑ (⌃p) goes
// further back, ↓ (⌃n) comes forward, ↵ goes. The chosen task replays over the desktop above it,
// each shot around the pointer where it was taken (replay.ts), its top windows on a line; the
// replay changes only when the choice does, once typing pauses. Plain HTML, nothing loaded: it has to be
// there at once.
import { REPLAY_CSS, REPLAY_JS } from "./replay.js";

/** The box's look: the sidebar's (its finder's popover, its grays, light and dark). The picker
 *  rests a third opaque a moment after each key, but only when the chosen task's replay passes
 *  behind it, so it shows through; a key brings it back. */
const BOX_CSS = `:root{color-scheme:light dark;--popover:oklch(1 0 0);--fg:oklch(.145 0 0);--muted:oklch(.556 0 0);--accent:oklch(.97 0 0);
--border:oklch(.922 0 0);--radius:.625rem}
@media (prefers-color-scheme:dark){:root{--popover:oklch(.205 0 0);--fg:oklch(.985 0 0);--muted:oklch(.708 0 0);
--accent:oklch(.269 0 0);--border:oklch(1 0 0/10%)}}
html,body{margin:0;height:100%;background:transparent;font:14px/1.6 Inter,-apple-system,system-ui,sans-serif;color:var(--fg);
-webkit-font-smoothing:antialiased}
#card{position:fixed;z-index:3;left:50%;bottom:52px;transform:translateX(-50%);width:min(640px,90vw);background:var(--popover);
border:1px solid var(--border);border-radius:var(--radius);overflow:hidden;
box-shadow:0 10px 15px -3px rgb(0 0 0/.25),0 4px 6px -4px rgb(0 0 0/.25)}
#say{display:flex;gap:6px;padding:5px 12px;border-bottom:1px solid var(--border);font-size:11px;color:var(--muted)}
#say b{font-weight:500;color:var(--fg)}
input{all:unset;box-sizing:border-box;width:100%;padding:9px 12px;border-top:1px solid var(--border);font-size:15px}
input::placeholder{color:var(--muted)}
#list{max-height:300px;overflow:auto;padding:3px 0;display:flex;flex-direction:column-reverse}
#list:empty{display:none}
.item{display:flex;align-items:center;gap:8px;margin:0 3px;padding:4px 9px;border-radius:calc(var(--radius) - 4px)}
.item.sel{background:var(--accent)}
.sw{width:8px;height:8px;border-radius:2px;flex:none}.sw.new{background:transparent!important;border:1.5px dashed var(--muted);box-sizing:border-box}
.t{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.d{flex:none;color:var(--muted);font-size:11px;font-variant-numeric:tabular-nums;opacity:.85}
#win{padding:5px 12px;font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;
text-overflow:ellipsis}
#win:empty{display:none}
#card{transition:opacity .25s ease}#card.rest{opacity:.35}
`;

/** The page, with Inter (the sidebar's typeface) embedded as `font`, a data URL ("" for the
 *  system's). */
export const boxPage = (font: string): string => `<!doctype html><meta charset="utf-8"><style>
${font ? `@font-face{font-family:Inter;src:url(${font}) format("woff2");font-weight:100 900}` : ""}
${BOX_CSS}${REPLAY_CSS}
</style><div class="rpf"><img><img></div><div id="card"><div id="say"><b></b><span></span></div>
<div id="list"></div><div id="win"></div><input id="in" autocomplete="off" spellcheck="false"></div><script>
${REPLAY_JS}
let show=null,sel=0,shown=[],asked=0,origin={x:0,y:0},restTimer=0,previewed=null,previewTimer=0,behind=false;
/** After each key, the picker rests (mostly see-through) once you pause, if the replay passes
 *  behind it; otherwise it stays as it is. */
function wake(){clearTimeout(restTimer);$("card").classList.remove("rest");
if(show&&show.kind==="pick"&&behind)restTimer=setTimeout(()=>$("card").classList.add("rest"),500)}
/** Does any of these shots fall behind the picker? */
function passesBehind(near){const c=$("card").getBoundingClientRect();
return near.some((f)=>f.x+origin.x<c.right&&f.x+origin.x+f.w>c.left&&f.y+origin.y<c.bottom&&f.y+origin.y+f.h>c.top)}
const $=(id)=>document.getElementById(id);
const has=(t,q)=>{t=t.toLowerCase();let i=0;for(const c of q.toLowerCase().replace(/\\s+/g,"")){i=t.indexOf(c,i);if(i<0)return false;i++}return true};
const mins=(ms)=>ms<60000?Math.round(ms/1000)+"s":Math.round(ms/60000)+"m";
/** Go back to the chosen task, or make the new one. */
function choose(it){if(!it)box.answer(null);else if(it.create)box.create(it.create);else box.answer(it.id)}
/** The chosen task's replay and windows: only when the choice changes, once typing pauses. */
function preview(){const it=shown[sel]&&!shown[sel].create?shown[sel]:null;if((it&&it.id)===previewed)return;previewed=it&&it.id;clearTimeout(previewTimer);
rpStop();$("win").textContent="";behind=false;wake();if(!it)return;previewTimer=setTimeout(()=>load(it),120)}
function load(it){const n=++asked;
box.preview(it.spans).then((p)=>{if(n!==asked||!p)return;
$("win").textContent=p.windows.map((w)=>(w.title&&w.title!==w.app?w.app+", "+w.title:w.app)+" "+mins(w.ms)).join(",  ")
||(p.near.length?"":"No shots of this one to replay");behind=passesBehind(p.near);wake();rpPlay(p.near,it.color,origin)})}
function draw(){const list=$("list");list.textContent="";if(show.kind!=="pick")return;
const q=$("in").value.trim();shown=show.items.filter((it)=>!q||has(it.title+" "+it.detail,q));
if(q&&!shown.some((it)=>it.title.toLowerCase()===q.toLowerCase()))shown.push({create:q,title:"New task \u201c"+q+"\u201d",detail:"",color:""});
sel=Math.min(sel,Math.max(0,shown.length-1));
shown.forEach((it,i)=>{const row=document.createElement("div");row.className="item"+(i===sel?" sel":"");
const sw=document.createElement("span");sw.className="sw"+(it.create?" new":"");sw.style.background=it.color;
const t=document.createElement("span");t.className="t";t.textContent=it.title;
const d=document.createElement("span");d.className="d";d.textContent=it.detail;
row.append(sw,t,d);row.onmousedown=(e)=>{e.preventDefault();choose(it)};
row.onmouseenter=()=>{if(sel!==i){sel=i;draw()}};list.append(row)});
list.children[sel]?.scrollIntoView({block:"nearest"});preview()}
window.box.onShow((s,o)=>{show=s;origin=o;sel=0;previewed=null;const name=s.kind==="name";rpStop();$("win").textContent="";
const say=$("say").children;say[0].textContent=name?"Task name":"Back to";
say[1].textContent=name?"↵ to name it, Esc or the pedal again to leave it unnamed":"↑↓ to choose, ↵ to go back (or start one by its name), the pedal again to leave tasks, Esc to stay";
$("in").value="";$("in").placeholder=name?"":"Type to narrow";
draw();wake();$("in").focus()});
$("in").addEventListener("input",()=>{sel=0;draw()});
addEventListener("keydown",(e)=>{if(!show)return;wake();const k=e.key;
if(k==="Escape"){e.preventDefault();box.answer(null);return}
if(k==="Enter"){e.preventDefault();if(show.kind==="name")box.answer($("in").value.trim()||null);else choose(shown[sel]);return}
if(show.kind!=="pick")return;
// The list runs upward from the input: up is further back.
const step=k==="ArrowUp"||(e.ctrlKey&&k==="p")?1:k==="ArrowDown"||(e.ctrlKey&&k==="n")?-1:0;
if(step&&shown.length){e.preventDefault();sel=(sel+step+shown.length)%shown.length;draw()}});
addEventListener("mousedown",(e)=>{if(!$("card").contains(e.target))box.answer(null)});
</script>`;
