// The replay of a task's shots around the pointer, over the desktop where each was taken (for the
// tasks' row, borderpage.ts, and the pedal box, boxpage.ts): script for those pages. Two layers:
// a frame fades in on top of the last, gliding from where the last one was, and only once it's
// fully in is the last one dropped (so nothing dips between frames); each decoded before it's
// shown; at the shots' own pace, three times as fast (no faster than 250ms a frame, no slower
// than 700ms), the last held a moment before it starts again. Framed in the task's color. The page has two <img class="rp"> and calls rpPlay(frames, color, origin) and rpStop().
export const REPLAY_CSS = `.rp{position:fixed;display:block;opacity:0;pointer-events:none;border-radius:6px;
transition:opacity .18s ease,left .22s ease,top .22s ease,width .22s ease,height .22s ease}`;

export const REPLAY_JS = `
const FADE_MS=180;
const rp={frames:[],i:0,timer:0,n:0,color:"#888",origin:{x:0,y:0},layers:[],top:0};
function rpPlace(img,f,glide){img.style.transition=glide?"":"none";
Object.assign(img.style,{left:f.x+rp.origin.x+"px",top:f.y+rp.origin.y+"px",width:f.w+"px",height:f.h+"px",
boxShadow:"0 0 0 3px "+rp.color+",0 18px 50px "+rp.color+"99,0 4px 16px rgb(0 0 0/.5)"})}
function rpStop(){rp.n++;clearTimeout(rp.timer);for(const l of rp.layers)l.style.opacity="0"}
function rpPlay(frames,color,origin){rpStop();rp.layers=[...document.querySelectorAll("img.rp")];
rp.frames=frames;rp.color=color;rp.origin=origin||{x:0,y:0};rp.i=0;if(frames.length)rpNext(rp.n)}
async function rpNext(n){const f=rp.frames[rp.i];const was=rp.frames[rp.i-1]||rp.frames[rp.frames.length-1];
const next=rp.layers[1-rp.top],cur=rp.layers[rp.top];next.src=f.src;try{await next.decode()}catch(e){}
if(n!==rp.n)return;next.style.opacity="0";rpPlace(next,was,false);next.style.zIndex="2";cur.style.zIndex="1";
void next.offsetWidth;rpPlace(next,f,true);next.style.opacity="1";rp.top=1-rp.top;
setTimeout(()=>{if(n===rp.n&&rp.layers[rp.top]!==cur){cur.style.transition="none";cur.style.opacity="0"}},FADE_MS+30);
const last=rp.i===rp.frames.length-1;const gap=last?1500:Math.min(700,Math.max(250,(rp.frames[rp.i+1].at-f.at)/3));
rp.i=last?0:rp.i+1;rp.timer=setTimeout(()=>rpNext(n),gap)}
`;
