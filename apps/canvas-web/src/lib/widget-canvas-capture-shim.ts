/**
 * Runtime shim injected into live HTML-in-Canvas widget iframes on Chromium 156 / Electron 45
 * (`captureElementImage` without `getElementImageDefaultSize`).
 *
 * Blink 156's `captureElementImage` paints nested `<canvas>` backing stores at 1:1 device pixels
 * instead of stretching them to `layoutBox * devicePixelRatio`, clipping sub-DPR canvases into the
 * top-left quadrant and cropping super-sampled canvases on zoom-out. Sizing each mismatched
 * `<canvas>`'s pre-transform layout box to `width / dpr × height / dpr` and scaling it back to its
 * target visual box with `transform: scale(sx, sy); transform-origin: 0 0` restores exact full-bleed
 * rendering without increasing GPU fragment cost.
 */
const SHIM_STYLE_AND_SYNC =
  "var state=new WeakMap();var pending=new Set();var scheduled=false;var syncingAll=false;" +
  "var PROPS=['width','height','minWidth','minHeight','maxWidth','maxHeight','transform','transformOrigin','marginRight','marginBottom','flexGrow','flexShrink'];" +
  "function readStyles(st){var out={};for(var i=0;i<PROPS.length;i++){var k=PROPS[i];out[k]=st[k];}return out;}" +
  "function restore(c,rec){if(!rec||!rec.active)return;var st=c.style;var ap=rec.applied;var sv=rec.saved;" +
  "for(var i=0;i<PROPS.length;i++){var k=PROPS[i];if(st[k]===ap[k]){st[k]=sv[k];}else{sv[k]=st[k];}}" +
  "rec.active=false;}" +
  "function applyScale(c,rec,tw,th,cw,ch,cs){" +
  "var st=c.style;var sx=tw/cw;var sy=th/ch;var ap={};" +
  "ap.width=cw+'px';ap.height=ch+'px';ap.minWidth='0px';ap.minHeight='0px';ap.maxWidth='none';ap.maxHeight='none';" +
  "ap.transformOrigin='0px 0px';ap.transform='scale('+sx+', '+sy+')';" +
  "var inFlow=cs.position!=='absolute'&&cs.position!=='fixed';" +
  "if(inFlow){" +
  "ap.marginRight=((parseFloat(cs.marginRight)||0)+(tw-cw))+'px';" +
  "ap.marginBottom=((parseFloat(cs.marginBottom)||0)+(th-ch))+'px';" +
  "ap.flexGrow='0';ap.flexShrink='0';" +
  "}else{ap.marginRight=st.marginRight;ap.marginBottom=st.marginBottom;ap.flexGrow=st.flexGrow;ap.flexShrink=st.flexShrink;}" +
  "for(var i=0;i<PROPS.length;i++){var k=PROPS[i];st[k]=ap[k];ap[k]=st[k];}" +
  "rec.applied=ap;rec.targetW=tw;rec.targetH=th;rec.active=true;}" +
  "function syncCanvas(c){" +
  "if(!c||!c.isConnected)return;" +
  "var rec=state.get(c);if(rec&&rec.active)restore(c,rec);" +
  "var bw=c.width;var bh=c.height;if(bw<1||bh<1)return;" +
  "var cs=getComputedStyle(c);if(cs.display==='none'||cs.visibility==='hidden')return;" +
  "if(cs.transform&&cs.transform!=='none')return;" +
  "var rect=c.getBoundingClientRect();var tw=rect.width;var th=rect.height;" +
  "if(tw<1||th<1)return;" +
  "var dpr=window.devicePixelRatio||1;" +
  "if(Math.abs(bw-tw*dpr)<=1&&Math.abs(bh-th*dpr)<=1)return;" +
  "var cw=bw/dpr;var ch=bh/dpr;if(cw<=0||ch<=0)return;" +
  "if(!rec){rec={active:false,targetW:tw,targetH:th,saved:readStyles(c.style),applied:{}};state.set(c,rec);}" +
  "else{rec.saved=readStyles(c.style);}" +
  "applyScale(c,rec,tw,th,cw,ch,cs);}";

const SHIM_HOOKS_AND_OBSERVERS =
  "function flush(){scheduled=false;var all=syncingAll;syncingAll=false;" +
  "if(all){pending.clear();var list=document.querySelectorAll('canvas');for(var i=0;i<list.length;i++)syncCanvas(list[i]);return;}" +
  "var items=[];pending.forEach(function(c){items.push(c);});pending.clear();" +
  "for(var j=0;j<items.length;j++)syncCanvas(items[j]);}" +
  "function schedule(c){if(c)pending.add(c);else syncingAll=true;" +
  "if(!scheduled){scheduled=true;Promise.resolve().then(flush);}}" +
  "function restoreAll(){var list=document.querySelectorAll('canvas');for(var i=0;i<list.length;i++){var r=state.get(list[i]);if(r&&r.active)restore(list[i],r);}}" +
  "function wrapDim(proto,prop,field){var d=Object.getOwnPropertyDescriptor(proto,prop);if(!d||!d.get)return;" +
  "Object.defineProperty(HTMLCanvasElement.prototype,prop,{configurable:true,get:function(){var r=state.get(this);return r&&r.active?Math.round(r[field]):d.get.call(this);}});}" +
  "wrapDim(Element.prototype,'clientWidth','targetW');wrapDim(Element.prototype,'clientHeight','targetH');" +
  "wrapDim(HTMLElement.prototype,'offsetWidth','targetW');wrapDim(HTMLElement.prototype,'offsetHeight','targetH');" +
  "function wrapSize(prop){var d=Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype,prop);if(!d||!d.set||!d.get)return;" +
  "Object.defineProperty(HTMLCanvasElement.prototype,prop,{configurable:true,get:d.get,set:function(v){d.set.call(this,v);schedule(this);}});}" +
  "wrapSize('width');wrapSize('height');" +
  "function onLayoutChange(){restoreAll();schedule(null);}" +
  "window.addEventListener('resize',onLayoutChange,true);" +
  "function watchDpr(){if(typeof matchMedia!=='function')return;" +
  "var mq=matchMedia('(resolution: '+(window.devicePixelRatio||1)+'dppx)');" +
  "var onChange=function(){onLayoutChange();watchDpr();};" +
  "if(typeof mq.addEventListener==='function')mq.addEventListener('change',onChange,{once:true});}" +
  "watchDpr();" +
  "if(typeof MutationObserver==='function'){" +
  "var mo=new MutationObserver(function(muts){for(var i=0;i<muts.length;i++){var m=muts[i];" +
  "if(m.type==='attributes'&&m.target&&m.target.tagName==='CANVAS'){schedule(m.target);}" +
  "else if(m.addedNodes&&m.addedNodes.length){for(var j=0;j<m.addedNodes.length;j++){var n=m.addedNodes[j];" +
  "if(!n||n.nodeType!==1)continue;if(n.tagName==='CANVAS')schedule(n);" +
  "else if(typeof n.querySelectorAll==='function'){var cs=n.querySelectorAll('canvas');for(var k=0;k<cs.length;k++)schedule(cs[k]);}}}}});" +
  "mo.observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['width','height']});}" +
  "if(document.readyState==='loading'){window.addEventListener('DOMContentLoaded',function(){schedule(null);});}else{schedule(null);}" +
  "window.addEventListener('load',function(){schedule(null);});";

const CANVAS_CAPTURE_SCALE_SHIM =
  "(function(){if(typeof HTMLCanvasElement==='undefined'||typeof WeakMap==='undefined')return;" +
  SHIM_STYLE_AND_SYNC +
  SHIM_HOOKS_AND_OBSERVERS +
  "})();";

/** Return the inline script body for compensating Chromium 156 `captureElementImage` `<canvas>` scaling. */
export function buildCanvasCaptureScaleShimSnippet(): string {
  return CANVAS_CAPTURE_SCALE_SHIM;
}
