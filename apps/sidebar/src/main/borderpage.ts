// The tasks' row's page (main/border.ts shows it): the current task's color around the screen
// (neutral gray with none), and along the bottom, centred in the room kept for it, the last few
// tasks then the current one ("No task" with none): dark glass pills with each task's color as a
// dot, the current one filled with its color and glowing. Hovering a bubble replays the task over
// the desktop: each shot around the pointer where it was taken, framed in the task's color, with
// its top windows in a card above the bubble; clicking an earlier one goes back to it. Plain HTML,
// nothing loaded.
export const BORDER_PAGE = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden;font-family:-apple-system,system-ui,sans-serif;
-webkit-font-smoothing:antialiased}
#b{position:fixed;inset:0;border:3px solid transparent;box-sizing:border-box;pointer-events:none}
#b.none{border-color:rgb(163 163 163/.7)}
#row{position:fixed;left:0;right:0;bottom:3px;height:37px;display:flex;align-items:center;justify-content:center;gap:6px;pointer-events:none}
.t{pointer-events:auto;display:flex;align-items:center;gap:6px;max-width:230px;height:22px;padding:0 11px 0 9px;
border-radius:999px;box-sizing:border-box;background:rgb(24 24 27/.82);color:rgb(244 244 245/.92);
border:1px solid rgb(255 255 255/.12);box-shadow:0 2px 10px rgb(0 0 0/.35);font:500 11.5px/1 inherit;cursor:default}
.t span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.t i{flex:none;width:8px;height:8px;border-radius:50%;background:var(--c)}
.t.past{cursor:pointer;transition:background .12s}.t.past:hover{background:rgb(39 39 42/.95);border-color:var(--c)}
.t.now{max-width:340px;background:var(--c);color:#fff;border-color:rgb(255 255 255/.35);font-weight:650;
box-shadow:0 0 0 1px rgb(0 0 0/.15),0 0 16px var(--c),0 2px 10px rgb(0 0 0/.35)}
.t.now i{background:#fff}
.t.empty{background:rgb(39 39 42/.82);color:rgb(212 212 216);border:1px dashed rgb(255 255 255/.45)}
.t.empty i{background:transparent;border:1.5px solid rgb(212 212 216)}
#replay{position:fixed;display:none;pointer-events:none;border-radius:6px}
#card{position:fixed;bottom:44px;max-width:360px;padding:7px 10px;border-radius:10px;background:rgb(24 24 27/.92);
color:#e4e4e7;border:1px solid rgb(255 255 255/.12);box-shadow:0 10px 30px rgb(0 0 0/.45);display:none;pointer-events:none}
#card .w{font-size:11px;color:#a1a1aa;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:16px}
</style><div id="b"></div><img id="replay"><div id="row"></div><div id="card"></div><script>
let frames=[],frame=0,timer=0,asked=0,origin={x:0,y:0},color="#888";
const $=(id)=>document.getElementById(id);
const mins=(ms)=>ms<60000?Math.round(ms/1000)+"s":Math.round(ms/60000)+"m";
function play(){clearTimeout(timer);const img=$("replay");if(!frames.length){img.style.display="none";return}
const f=frames[frame];img.src=f.src;Object.assign(img.style,{left:f.x+origin.x+"px",top:f.y+origin.y+"px",width:f.w+"px",height:f.h+"px",
display:"block",boxShadow:"0 0 0 3px "+color+",0 18px 50px "+color+"99,0 4px 16px rgb(0 0 0/.5)"});
const end=frame===frames.length-1;frame=end?0:frame+1;timer=setTimeout(play,end?1200:250)}
function hide(){asked++;clearTimeout(timer);frames=[];$("replay").style.display="none";$("card").style.display="none";border.hover(false)}
function hover(el,t){border.hover(true);const n=++asked;color=t.color;
border.preview(t.spans).then((p)=>{if(n!==asked||!p)return;const card=$("card");card.textContent="";
const lines=p.windows.map((w)=>(w.title&&w.title!==w.app?w.app+", "+w.title:w.app)+"  "+mins(w.ms));
if(!p.near.length)lines.push("No shots of this one to replay");
for(const l of lines){const d=document.createElement("div");d.className="w";d.textContent=l;card.append(d)}
const r=el.getBoundingClientRect();card.style.display="block";
card.style.left=Math.max(8,Math.min(innerWidth-card.offsetWidth-8,r.left+r.width/2-card.offsetWidth/2))+"px";
frames=p.near;frame=0;play()})}
function bubble(t,kind){const el=document.createElement("div");el.className="t "+kind;
const dot=document.createElement("i");const label=document.createElement("span");label.textContent=t.label;el.append(dot,label);
if(t.color)el.style.setProperty("--c",t.color);
if(t.spans){el.onmouseenter=()=>hover(el,t);el.onmouseleave=hide}
if(kind==="past")el.onclick=()=>{hide();border.pick(t.id)};return el}
border.onShow((s,o)=>{origin=o;$("b").className=s.current?"":"none";$("b").style.borderColor=s.current?s.current.color:"";
const row=$("row");row.textContent="";hide();
for(const t of s.recent)row.append(bubble(t,"past"));
row.append(s.current?bubble(s.current,"now"):bubble({label:"No task"},"empty"))});
</script>`;
