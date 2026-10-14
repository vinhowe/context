// The tasks' row's page (main/border.ts shows it): along the bottom, centred in the room kept for it, the last few
// tasks then the current one ("No task" with none): dark glass pills with each task's color as a
// dot, the current one filled with its color and glowing. Hovering a bubble replays the task over
// the desktop: each shot around the pointer where it was taken, framed in the task's color, with
// its top windows in a card above the bubble; clicking an earlier one goes back to it, and
// right-clicking one names it. When a task stops being current, its card rises from its bubble
// for a few seconds: how long it counted, its top windows, and (unnamed) how to name it. Between
// them, the tasks Claude waits on you in (shared/waits.ts): pills like the rest, bouncing until
// you go (in a still slot, so where the mouse finds it doesn't move), with how long it's waited
// (and Lucide's message-circle-question when Claude asks you something); clicking one goes to it
// (the current one, waited on, bounces too). Plain HTML,
// nothing loaded.
import { REPLAY_CSS, REPLAY_JS } from "./replay.js";

export const BORDER_PAGE = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden;font-family:-apple-system,system-ui,sans-serif;
-webkit-font-smoothing:antialiased}
#row{position:fixed;left:0;right:0;bottom:3px;height:37px;display:flex;align-items:center;justify-content:center;gap:6px;pointer-events:none}
#row{transition:opacity .15s,visibility .15s}#row.away{opacity:0;visibility:hidden}
.t{pointer-events:auto;display:flex;align-items:center;gap:6px;max-width:230px;height:22px;padding:0 11px 0 9px;
border-radius:999px;box-sizing:border-box;background:rgb(24 24 27/.82);color:rgb(244 244 245/.92);
border:1px solid rgb(255 255 255/.12);box-shadow:0 2px 10px rgb(0 0 0/.35);font:500 11.5px/1 inherit;cursor:default}
.t span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.t i{flex:none;width:8px;height:8px;border-radius:50%;background:var(--c)}
.t.past{cursor:pointer;transition:background .12s}.t.past:hover{background:rgb(39 39 42/.95);border-color:var(--c)}
.t.now{max-width:340px;background:var(--c);color:#fff;border-color:rgb(255 255 255/.35);font-weight:650;
box-shadow:0 0 0 1px rgb(0 0 0/.15),0 0 16px var(--c),0 2px 10px rgb(0 0 0/.35)}
.t.now i{background:#fff}
.t.empty{background:rgb(39 39 42/.82);color:rgb(212 212 216);border:1px dashed rgb(255 255 255/.45);cursor:pointer;
transition:background .12s,border-color .12s}.t.empty:hover{background:rgb(52 52 56/.95);border-color:rgb(255 255 255/.7)}
.t.empty svg{flex:none;width:12px;height:12px;margin-right:-1px}
.t.wait b{flex:none;font-weight:500;color:rgb(244 244 245/.5);font-variant-numeric:tabular-nums}.t.now.wait b{color:rgb(255 255 255/.75)}
.slot{pointer-events:auto;display:flex;cursor:pointer}.slot>.t{pointer-events:none}.slot:hover>.t.past{background:rgb(39 39 42/.95);border-color:var(--c)}
.t.wait{animation:hop 2.2s cubic-bezier(.3,.7,.4,1) infinite}.t svg.q{flex:none;width:12px;height:12px}
@keyframes hop{0%,35%,100%{transform:translateY(0)}10%{transform:translateY(-12px)}18%{transform:translateY(0)}24%{transform:translateY(-4px)}}
${REPLAY_CSS}
#card{position:fixed;bottom:44px;max-width:360px;padding:7px 10px;border-radius:10px;background:rgb(24 24 27/.92);
color:#e4e4e7;border:1px solid rgb(255 255 255/.12);box-shadow:0 10px 30px rgb(0 0 0/.45);display:none;pointer-events:none}
#card .w{font-size:11px;color:#a1a1aa;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:16px}
#card .h{font-size:12px;font-weight:600;color:#f4f4f5;line-height:18px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
</style><div class="rpf"><img><img></div><div id="row"></div><div id="card"></div><script>
${REPLAY_JS}
let asked=0,was=null,summaryTimer=0;
/** A summary of a task just left, over its bubble, for a few seconds. */
const SUMMARY_MS=4000;
const $=(id)=>document.getElementById(id);
const mins=(ms)=>ms<60000?Math.round(ms/1000)+"s":Math.round(ms/60000)+"m";
function hide(){asked++;rpStop();clearTimeout(summaryTimer);$("card").style.display="none";border.hover(false)}
/** The card over a bubble: a title line, then lines (each a window and its time). */
function card(el,title,lines){const c=$("card");c.textContent="";
if(title){const h=document.createElement("div");h.className="h";h.textContent=title;c.append(h)}
for(const l of lines){const d=document.createElement("div");d.className="w";d.textContent=l;c.append(d)}
const r=el.getBoundingClientRect();c.style.display="block";
c.style.left=Math.max(8,Math.min(innerWidth-c.offsetWidth-8,r.left+r.width/2-c.offsetWidth/2))+"px"}
const windowLines=(p)=>p.windows.map((w)=>(w.title&&w.title!==w.app?w.app+", "+w.title:w.app)+"  "+mins(w.ms));
function summary(el,t){const n=++asked;border.preview(t.spans).then((p)=>{if(n!==asked||!p)return;
card(el,t.label+"  "+mins(p.ms),[...windowLines(p),...(t.named?[]:["Right-click to name it"])]);
summaryTimer=setTimeout(()=>{if(n===asked)$("card").style.display="none"},SUMMARY_MS)})}
function hover(el,t,replay){border.hover(true);const n=++asked;
border.preview(t.spans).then((p)=>{if(n!==asked||!p)return;
card(el,"",[...windowLines(p),...(!replay||p.near.length?[]:["No shots of this one to replay"])]);if(replay)rpPlay(p.near,t.color)})}
// Lucide's message-circle-question: Claude asks you something.
const ASKS='<svg class="q" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/></svg>';
const waited=(w)=>{const m=Math.floor((Date.now()-w.since)/60000);return m<1?"now":m<60?m+"m":Math.floor(m/60)+"h"};
/** A bubble waited on: it bounces, and says how long (and if Claude asks you something). */
function waits(el,w,id){el.classList.add("wait");
// Each to its own beat: a pace of its own (by its id), from when it began waiting, so they don't
// jump together, and each keeps its step when the row's drawn again.
let h=0;for(const c of id)h=(h*31+c.charCodeAt(0))>>>0;const pace=1900+(h%7)*100;
el.style.animationDuration=pace+"ms";el.style.animationDelay=-((Date.now()-w.since)%pace)+"ms";
if(w.for==="answer")el.insertAdjacentHTML("beforeend",ASKS);
const b=document.createElement("b");b.textContent=waited(w);el.append(b)}
const PLUS='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>';
function bubble(t,kind){const el=document.createElement("div");el.className="t "+kind;
const dot=document.createElement("i");const label=document.createElement("span");label.textContent=t.label;el.append(dot,label);
if(t.color)el.style.setProperty("--c",t.color);
// The current task's card says its windows, but doesn't replay it: you're in it.
if(t.spans){el.onmouseenter=()=>hover(el,t,kind!=="now");el.onmouseleave=hide}
if(kind==="past"||t.waiting)el.onclick=()=>{hide();border.pick(t.id)};
if(t.waiting)waits(el,t.waiting,t.id);
// No task: a click opens the picker, as F16 does (Lucide's plus says it can).
if(kind==="empty"){dot.outerHTML=PLUS;el.onclick=()=>{hide();border.openPicker()};
// (The window lets the mouse through but over a bubble: this one has no replay to start that.)
el.onmouseenter=()=>border.hover(true);el.onmouseleave=()=>border.hover(false)}
if(t.id)el.oncontextmenu=(e)=>{e.preventDefault();hide();border.name(t.id,t.color)};
el.dataset.id=t.id||"";return t.waiting?still(el):el}
/** A bouncing bubble in a slot that stays put, where the mouse finds it: the slot takes its
 *  hover, click and right-click. */
function still(el){const slot=document.createElement("div");slot.className="slot";slot.dataset.id=el.dataset.id;
for(const k of["onmouseenter","onmouseleave","onclick","oncontextmenu"]){slot[k]=el[k];el[k]=null}
slot.append(el);return slot}
/** A task's mark in the sidebar's log hovered: its replay (none: stop). */
border.onReplay((near,color)=>{hide();if(near.length)rpPlay(near,color)});
/** The Dock is up: the row steps aside (its room kept), and any card or replay with it. */
border.onDock((up)=>{$("row").classList.toggle("away",up);if(up)hide()});
let shown=null;
border.onShow((s)=>{shown=s;const row=$("row");row.textContent="";hide();
for(const t of s.recent)row.append(bubble(t,"past"));
for(const t of s.waiting)row.append(bubble(t,"past"));
row.append(s.current?bubble(s.current,"now"):bubble({label:"No task"},"empty"));
const now=s.current?s.current.id:null;const left=was&&was!==now?s.recent.find((t)=>t.id===was):null;was=now;
const el=left&&row.querySelector('[data-id="'+left.id+'"]');if(el)summary(el,left)});
// How long each has waited, said again while it waits.
setInterval(()=>{if(!shown)return;for(const t of[...shown.waiting,shown.current]){if(!t||!t.waiting)continue;
const b=$("row").querySelector('[data-id="'+t.id+'"] b');if(b)b.textContent=waited(t.waiting)}},30000);
</script>`;
