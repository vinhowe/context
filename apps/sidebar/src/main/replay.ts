// The replay of a task's shots around the pointer (for the tasks' row, borderpage.ts, and the
// pedal box, boxpage.ts): style and script for those pages. A fixed frame in the middle of the
// screen, whatever display the shots were on, framed in the task's color with a steady shadow.
// Inside it, each shot slides in from the way the pointer went (a shot's width across the screen
// is a third of the frame, at most half), fading in fully on top before the last is dropped. Each
// shot is decoded before it's shown; at the shots' own pace, three times as fast (no faster than
// 250ms a shot, no slower than 700ms), the last held a moment before it starts again. The page
// has <div class="rpf"><img><img></div> and calls rpPlay(frames, color) and rpStop().
export const REPLAY_CSS = `.rpf{position:fixed;left:50%;top:42%;transform:translate(-50%,-50%);width:min(900px,62vw);
aspect-ratio:1000/640;display:none;pointer-events:none;border-radius:8px;overflow:hidden;background:#0a0a0a;z-index:1}
.rpf img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;
transition:opacity .2s ease,transform .36s cubic-bezier(.2,.7,.2,1)}`;

export const REPLAY_JS = `
const FADE_MS=200,DRIFT=1/3,MOST=.5;
const rp={frames:[],i:0,timer:0,n:0,box:null,layers:[],top:0};
function rpStop(){rp.n++;clearTimeout(rp.timer);if(rp.box)rp.box.style.display="none";
for(const l of rp.layers){l.style.transition="none";l.style.opacity="0"}}
function rpPlay(frames,color){rpStop();rp.box=document.querySelector(".rpf");rp.layers=[...rp.box.querySelectorAll("img")];
rp.frames=frames;rp.i=0;rp.box.style.boxShadow="0 0 0 3px "+color+",0 16px 44px "+color+"80,0 4px 14px rgb(0 0 0/.45)";
if(frames.length){rp.box.style.display="block";rpNext(rp.n)}}
/** How far (px in the frame) the pointer went between two shots, kept within the frame. */
function rpDrift(was,f){if(!was)return[0,0];const W=rp.box.clientWidth,H=rp.box.clientHeight,k=W/f.w*DRIFT;
const clamp=(v,m)=>Math.max(-m,Math.min(m,v));return[clamp((f.x-was.x)*k,W*MOST),clamp((f.y-was.y)*k,H*MOST)]}
async function rpNext(n){const f=rp.frames[rp.i];const next=rp.layers[1-rp.top],cur=rp.layers[rp.top];
next.src=f.src;try{await next.decode()}catch(e){}if(n!==rp.n)return;
const [mx,my]=rpDrift(rp.frames[rp.i-1],f);
next.style.transition="none";next.style.opacity="0";next.style.transform="translate("+mx+"px,"+my+"px)";
next.style.zIndex="2";cur.style.zIndex="1";void next.offsetWidth;next.style.transition="";
next.style.transform="translate(0,0)";next.style.opacity="1";cur.style.transform="translate("+(-mx)+"px,"+(-my)+"px)";
rp.top=1-rp.top;
setTimeout(()=>{if(n===rp.n&&rp.layers[rp.top]!==cur){cur.style.transition="none";cur.style.opacity="0"}},FADE_MS+160);
const last=rp.i===rp.frames.length-1;const gap=last?1500:Math.min(700,Math.max(250,(rp.frames[rp.i+1].at-f.at)/3));
rp.i=last?0:rp.i+1;rp.timer=setTimeout(()=>rpNext(n),gap)}
`;
