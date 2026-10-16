// The pedal box's page (main/box.ts shows it): a panel at the bottom of the display, just above
// the tasks' row, so the screen stays in view; its input is at the bottom, so it never moves as
// the list narrows. The list grows upward from the input, the last task nearest it: ↑ (⌃p) goes
// further back, ↓ (⌃n) comes forward, ↵ goes back to the one chosen, ⌘⌫ drops it (a mistake).
// Typing narrows and ranks it as the sidebar's finder does (shared/fuzzy.ts: word starts, letters
// together, a name before a window's title on a tie), slips forgiven last ("episem" finds
// "eipsem"); ⇧↵ starts one by the name typed, whatever's listed. To name a task just begun, type and
// ↵ (Esc leaves it unnamed); or go back to an earlier one instead, and the new one goes. The
// chosen task's top windows are on a line, changed only when the choice is, once typing pauses.
// Plain HTML, nothing loaded: it has to be there at once.
import { fuzzyScore, startsWords } from "../shared/fuzzy";

/** The box's look: the sidebar's (its finder's popover, its grays, light and dark). */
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
#win{min-height:17px;transition:opacity .12s}#win.stale{opacity:.45}
`;

/** The box's script: the list, matching what's typed, the keys, and the chosen task's windows. */
const BOX_JS = `let show=null,sel=0,shown=[],asked=0,previewed=null,previewTimer=0;
const $=(id)=>document.getElementById(id);
const naming=()=>show.kind==="name";
const fuzzyScore=(${fuzzyScore.toString()});
const startsWords=(${startsWords.toString()});
/** Edits from one word to the other, a swap of two letters one edit. */
function edits(a,b){let prev=[],row=Array.from({length:b.length+1},(_,j)=>j);
for(let i=1;i<=a.length;i++){const two=prev;prev=row;row=[i];
for(let j=1;j<=b.length;j++){row[j]=Math.min(prev[j]+1,row[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));
if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])row[j]=Math.min(row[j],two[j-2]+1)}}return row[b.length]}
/** A title like what was typed, typos and all: each typed word the start of one of its words, or
 *  nearly (one slip in a word of four letters, two in one of eight). "episem" finds "eipsem". */
function near(t,q){const words=t.toLowerCase().split(/\\s+/);
return q.toLowerCase().split(/\\s+/).filter(Boolean).every((w)=>{const slips=w.length<4?0:w.length<8?1:2;
return words.some((x)=>Math.min(edits(x.slice(0,w.length),w),edits(x,w))<=slips)})}
const mins=(ms)=>ms<60000?Math.round(ms/1000)+"s":Math.round(ms/60000)+"m";
/** Go back to the chosen task, or make the new one; naming, with none chosen, the name typed. */
function choose(it){if(it&&it.create)box.create(it.create);else if(it)box.pick(it.id);else box.answer(naming()?$("in").value.trim()||null:null)}
/** The chosen task's windows: only when the choice changes, once typing pauses. */
function preview(){const it=shown[sel]&&!shown[sel].create?shown[sel]:null;if((it&&it.id)===previewed)return;previewed=it&&it.id;clearTimeout(previewTimer);
if(!it){$("win").textContent="";return}$("win").classList.add("stale");previewTimer=setTimeout(()=>load(it),120)}
function load(it){const n=++asked;
box.preview(it.spans).then((p)=>{if(n!==asked||!p)return;$("win").classList.remove("stale");
$("win").textContent=p.windows.map((w)=>(w.title&&w.title!==w.app?w.app+", "+w.title:w.app)+" "+mins(w.ms)).join(",  ")})}
/** How well an item matches what's typed (0: not at all): its title, scored as the finder does
 *  (one called by a name a little ahead on a tie); else with its detail too, far behind; else its
 *  words with a slip or two, last of all. */
function score(it,q){const s=fuzzyScore(q,it.title);if(s>0)return s+(it.named?2:0);
const d=fuzzyScore(q,it.title+" "+it.detail);return d>0?d/10:near(it.title,q)?0.01:0}
/** The tasks like what's typed, best first (ties: as listed, the most recent first), one called
 *  just that first of all. Picking, a new one by that name too: one word narrows, so it comes
 *  last; words are a name, so it comes after the titles whose words they start, before the rest. */
function matches(q){if(!q)return {all:[...show.items],same:false};const lq=q.toLowerCase();
const all=show.items.map((it,i)=>({it,i,s:score(it,q)})).filter((x)=>x.s>0).sort((a,b)=>b.s-a.s||a.i-b.i).map((x)=>x.it);
const same=all.findIndex((it)=>it.title.toLowerCase()===lq);if(same>0)all.unshift(...all.splice(same,1));
if(naming()||same>=0)return {all,same:same>=0};
const make={create:q,title:"New task “"+q+"”",detail:"",color:""};
if(!/\\s/.test(q))return {all:[...all,make],same:false};
const good=all.filter((it)=>startsWords(q,it.title));
return {all:[...good,make,...all.filter((it)=>!good.includes(it))],same:false}}
/** Typing: picking, the first is chosen; naming, the name typed is, unless a task is called that. */
function retype(){const q=$("in").value.trim();const m=matches(q);sel=naming()&&!m.same?-1:0;draw()}
function draw(){const list=$("list");list.textContent="";shown=matches($("in").value.trim()).all;
sel=Math.max(naming()?-1:0,Math.min(sel,shown.length-1));
shown.forEach((it,i)=>{const row=document.createElement("div");row.className="item"+(i===sel?" sel":"");
const sw=document.createElement("span");sw.className="sw"+(it.create?" new":"");sw.style.background=it.color;
const t=document.createElement("span");t.className="t";t.textContent=it.title;
const d=document.createElement("span");d.className="d";d.textContent=it.detail;
row.append(sw,t,d);row.onmousedown=(e)=>{e.preventDefault();choose(it)};
row.onmouseenter=()=>{if(sel!==i){sel=i;draw()}};list.append(row)});
list.children[sel]?.scrollIntoView({block:"nearest"});preview()}
/** ⌘⌫: the chosen task was a mistake; it goes. */
function drop(){const it=shown[sel];if(!it||it.create)return;box.drop(it.id);show.items=show.items.filter((x)=>x!==it);draw()}
window.box.onShow((s)=>{show=s;previewed=null;const name=naming();$("win").textContent="";
const say=$("say").children;say[0].textContent=name?"Task name":"Back to";
say[1].textContent=name?"↵ to name it, ↑ to go back to one instead, Esc or the pedal again to leave it unnamed"
:"↑↓ to choose, ↵ to go back (or start one by its name), ⇧↵ to start one by the name typed, ⌘⌫ to drop one, the pedal (or right ⌥) again to leave tasks, Esc to stay";
$("in").value="";$("in").placeholder=name?"":"Type to narrow";
retype();$("in").focus()});
$("in").addEventListener("input",retype);
addEventListener("keydown",(e)=>{if(!show)return;const k=e.key;
if(k==="Escape"){e.preventDefault();box.answer(null);return}
if(k==="Enter"&&e.shiftKey){e.preventDefault();const q=$("in").value.trim();if(q){if(naming())box.answer(q);else box.create(q)}return}
if(k==="Enter"){e.preventDefault();choose(shown[sel]);return}
if(k==="Backspace"&&e.metaKey){e.preventDefault();drop();return}
// The list runs upward from the input: up is further back. Naming, below the list is the name.
const step=k==="ArrowUp"||(e.ctrlKey&&k==="p")?1:k==="ArrowDown"||(e.ctrlKey&&k==="n")?-1:0;
const low=naming()?-1:0,n=shown.length-low;
if(step&&shown.length){e.preventDefault();sel=(sel-low+step+n)%n+low;draw()}});
addEventListener("mousedown",(e)=>{if(!$("card").contains(e.target))box.answer(null)});
`;

/** The page, with Inter (the sidebar's typeface) embedded as `font`, a data URL ("" for the
 *  system's). */
export const boxPage = (font: string): string => `<!doctype html><meta charset="utf-8"><style>
${font ? `@font-face{font-family:Inter;src:url(${font}) format("woff2");font-weight:100 900}` : ""}
${BOX_CSS}
</style><div id="card"><div id="say"><b></b><span></span></div>
<div id="list"></div><div id="win"></div><input id="in" autocomplete="off" spellcheck="false"></div><script>
${BOX_JS}</script>`;
