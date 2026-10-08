// The replay of a task's shots around the pointer, over the desktop where each was taken (for the
// tasks' row, borderpage.ts, and the pedal box, boxpage.ts): style and script for those pages.
// One frame, framed in the task's color with a steady shadow, glides from where a shot was to
// where the next is; inside it, the next shot fades in fully on top before the last is dropped
// (so nothing dips, and the shadow never doubles). Each shot is decoded before it's shown; at the
// shots' own pace, three times as fast (no faster than 250ms a shot, no slower than 700ms), the
// last held a moment before it starts again. The page has <div class="rpf"><img><img></div> and
// calls rpPlay(frames, color, origin) and rpStop().
export const REPLAY_CSS = `.rpf{position:fixed;display:none;pointer-events:none;border-radius:6px;overflow:hidden;
transition:left .22s ease,top .22s ease,width .22s ease,height .22s ease}
.rpf img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .18s ease}`;

export const REPLAY_JS = `
const FADE_MS=180;
const rp={frames:[],i:0,timer:0,n:0,origin:{x:0,y:0},box:null,layers:[],top:0};
function rpStop(){rp.n++;clearTimeout(rp.timer);if(rp.box)rp.box.style.display="none";
for(const l of rp.layers){l.style.transition="none";l.style.opacity="0"}}
function rpPlay(frames,color,origin){rpStop();rp.box=document.querySelector(".rpf");rp.layers=[...rp.box.querySelectorAll("img")];
rp.frames=frames;rp.origin=origin||{x:0,y:0};rp.i=0;
rp.box.style.boxShadow="0 0 0 3px "+color+",0 16px 44px "+color+"80,0 4px 14px rgb(0 0 0/.45)";if(frames.length)rpNext(rp.n)}
function rpPlace(f,glide){const b=rp.box;b.style.transition=glide?"":"none";
Object.assign(b.style,{left:f.x+rp.origin.x+"px",top:f.y+rp.origin.y+"px",width:f.w+"px",height:f.h+"px",display:"block"})}
async function rpNext(n){const f=rp.frames[rp.i];const next=rp.layers[1-rp.top],cur=rp.layers[rp.top];
next.src=f.src;try{await next.decode()}catch(e){}if(n!==rp.n)return;
rpPlace(f,rp.box.style.display==="block");next.style.transition="none";next.style.opacity="0";
next.style.zIndex="2";cur.style.zIndex="1";void next.offsetWidth;next.style.transition="";next.style.opacity="1";rp.top=1-rp.top;
setTimeout(()=>{if(n===rp.n&&rp.layers[rp.top]!==cur){cur.style.transition="none";cur.style.opacity="0"}},FADE_MS+30);
const last=rp.i===rp.frames.length-1;const gap=last?1500:Math.min(700,Math.max(250,(rp.frames[rp.i+1].at-f.at)/3));
rp.i=last?0:rp.i+1;rp.timer=setTimeout(()=>rpNext(n),gap)}
`;
