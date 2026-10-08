// The tasks' row's page (main/border.ts shows it): the current task's color around the screen
// (neutral gray with none), and along the bottom, centred in the room kept for it, the last few
// tasks then the current one ("No task" with none). Hovering a bubble floats its preview above
// it (the crops around the pointer as a flipbook, its top windows); clicking an earlier one goes
// back to it. Plain HTML, nothing loaded.
export const BORDER_PAGE = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden;font-family:-apple-system,system-ui,sans-serif}
#b{position:fixed;inset:0;border:3px solid transparent;box-sizing:border-box;pointer-events:none}
#b.none{border-color:rgb(163 163 163/.7)}
#row{position:fixed;left:0;right:0;bottom:3px;height:37px;display:flex;align-items:center;justify-content:center;gap:6px;pointer-events:none}
.t{pointer-events:auto;max-width:220px;padding:1px 10px;border-radius:999px;color:#fff;white-space:nowrap;overflow:hidden;
text-overflow:ellipsis;font:500 11px/18px inherit;box-shadow:0 1px 4px rgb(0 0 0/.3);opacity:.9;cursor:default}
.t.past{cursor:pointer}.t.past:hover{opacity:1;outline:2px solid rgb(255 255 255/.8)}
.t.now{opacity:1;font-weight:700;font-size:12px;max-width:320px;outline:2px solid rgb(255 255 255/.9);outline-offset:1px}
.t.empty{background:#525252;color:#e5e5e5;outline:2px dashed rgb(255 255 255/.6);outline-offset:1px}
#pv{position:fixed;bottom:46px;width:360px;padding:8px;border-radius:10px;background:rgb(23 23 23/.92);color:#e5e5e5;
box-shadow:0 10px 30px rgb(0 0 0/.45);display:none;pointer-events:none}
#pv img{display:block;width:100%;border-radius:6px;aspect-ratio:1000/640;object-fit:cover;background:#111}
#pv .w{font-size:11px;color:#a3a3a3;margin-top:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#pv .none{font-size:11px;color:#a3a3a3;padding:24px 0;text-align:center}
</style><div id="b"></div><div id="row"></div><div id="pv"></div><script>
let frames=[],frame=0,timer=0,asked=0;
const $=(id)=>document.getElementById(id);
const mins=(ms)=>ms<60000?Math.round(ms/1000)+"s":Math.round(ms/60000)+"m";
function flip(){clearTimeout(timer);const img=$("flipimg");if(!img||!frames.length)return;img.src=frames[frame];
const end=frame===frames.length-1;frame=end?0:frame+1;timer=setTimeout(flip,end?1200:250)}
function hide(){asked++;clearTimeout(timer);$("pv").style.display="none";border.hover(false)}
function hover(el,t){border.hover(true);const n=++asked;const pv=$("pv");
border.preview(t.spans).then((p)=>{if(n!==asked||!p)return;pv.textContent="";
const shots=p.near.length?p.near:p.last?[p.last]:[];
if(shots.length){const img=document.createElement("img");img.id="flipimg";pv.append(img)}
else{const none=document.createElement("div");none.className="none";none.textContent="No screenshots of this one";pv.append(none)}
for(const w of p.windows){const d=document.createElement("div");d.className="w";
d.textContent=(w.title&&w.title!==w.app?w.app+", "+w.title:w.app)+"  "+mins(w.ms);pv.append(d)}
const r=el.getBoundingClientRect();const x=Math.max(8,Math.min(innerWidth-368,r.left+r.width/2-180));
pv.style.left=x+"px";pv.style.display="block";frames=shots;frame=0;flip()})}
function bubble(t,kind){const el=document.createElement("div");el.className="t "+kind;el.textContent=t.label;
if(t.color)el.style.background=t.color;
if(t.spans){el.onmouseenter=()=>hover(el,t);el.onmouseleave=hide}
if(kind==="past")el.onclick=()=>{hide();border.pick(t.id)};return el}
border.onShow((s)=>{$("b").className=s.current?"":"none";$("b").style.borderColor=s.current?s.current.color:"";
const row=$("row");row.textContent="";hide();
for(const t of s.recent)row.append(bubble(t,"past"));
row.append(s.current?bubble(s.current,"now"):bubble({label:"No task"},"empty"))});
</script>`;
