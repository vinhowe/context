// The off-ramp's look: a dark table under a lamp (one look, light or dark outside: the foil is
// made for it), and the cards on it as trading cards (holocard.ts). Each card's foil is a canvas a
// margin wider than the card (holo/surface.ts MARGIN), screened over it; its shadow lies on the
// table, not turned with it. Without WebGPU (.nogpu), a flat foil stands in.
import { DISPLAY, LABEL, TEXT } from "./holo/fonts";
import { MARGIN, MAT } from "./holo/surface";

const display = `"${DISPLAY}", Georgia, "Times New Roman", serif`;
const text = `"${TEXT}", Georgia, "Times New Roman", serif`;
const label = `"${LABEL}", "Arial Narrow", -apple-system, system-ui, sans-serif`;

export const TABLE_CSS = `.ramp{--bg:#0d0e15;--pool:#1d2030;--fg:#f2f2f7;--muted:#9a9cb3;--line:#3a3d57;
background:radial-gradient(ellipse 70% 55% at 50% 22%,var(--pool),var(--bg) 70%),var(--bg);color:var(--fg);
font:500 15px/1.4 ${label};color-scheme:dark}
.ask{font:500 15px/1.2 ${label};letter-spacing:.02em;color:var(--muted)}
button.plain{font:600 14px/1 ${label};letter-spacing:.02em;padding:8px 14px;border-radius:8px;cursor:pointer;
border:1px solid var(--line);background:transparent;color:var(--fg);display:inline-flex;align-items:center;gap:6px}
button.quiet{font:500 13px/1 ${label};padding:4px 6px;border:0;background:transparent;color:var(--muted);cursor:pointer}
button.quiet:hover:not(:disabled){color:var(--fg);text-decoration:underline}
button:disabled{opacity:.5;cursor:default}
kbd{font:inherit}
.top{font-family:${label}}`;

export const CARD_CSS = `.cards{display:flex;flex-wrap:wrap;justify-content:center;gap:44px}
.card{position:relative;flex:0 0 auto;width:300px;height:420px;cursor:pointer;transition:transform .25s ease,opacity .25s ease;
--body:#14162a;--plate:#272b48;--plate-fg:#f6f3ea;--plate-muted:#c3c6de;--parchment:#ebe5d4;--ink:#1f1c16}
.card.gold{--body:#1b140a;--plate:#3d2e17;--plate-muted:#e2cfa6;--parchment:#f1e5c6}
.tilt{position:relative;width:100%;height:100%;will-change:transform}
.face{position:absolute;inset:0;border-radius:16px;overflow:hidden;background:#000;box-shadow:0 0 0 1px rgb(255 255 255/.14)}
.edge{position:absolute;inset:0;border-radius:16px;background:linear-gradient(180deg,#ebe7dc,#aaa598);
box-shadow:inset 0 0 0 1px rgb(0 0 0/.55)}
.shadow{position:absolute;inset:8px 10px 0;border-radius:18px;background:rgb(0 0 0/.85);filter:blur(20px);
will-change:transform,opacity;pointer-events:none}
.shade{position:absolute;inset:0;z-index:1;background:#000;opacity:0;pointer-events:none}
.tilt canvas{position:absolute;left:-${String(MARGIN)}px;top:-${String(MARGIN)}px;width:calc(100% + ${String(2 * MARGIN)}px);
height:calc(100% + ${String(2 * MARGIN)}px);mix-blend-mode:screen;pointer-events:none;z-index:2}
.inner{position:absolute;inset:10px;z-index:1;border-radius:9px;background:var(--body);display:flex;flex-direction:column;
gap:6px;padding:7px;box-sizing:border-box;text-align:left}
.plate{background-color:var(--plate);background-image:var(--print,none);background-size:128px;background-blend-mode:soft-light;
color:var(--plate-fg);border-radius:5px;
box-shadow:inset 0 1px 0 rgb(255 255 255/.18),inset 0 -1px 0 rgb(0 0 0/.55),0 1px 2px rgb(0 0 0/.5)}
.name{margin:0;padding:6px 10px 7px;font:800 17px/1.08 ${display};letter-spacing:-.005em;text-wrap:balance}
.name span{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.name a,.text a{color:inherit;text-decoration:none}.name a:hover,.text a:hover{text-decoration:underline;text-underline-offset:2px}
.art{height:37%;flex-shrink:0;border-radius:3px;overflow:hidden;background:#000;
box-shadow:0 0 0 1px rgb(0 0 0/.8),0 0 0 2px rgb(255 255 255/.16)}
.picture{display:block;width:100%;height:100%;object-fit:cover}.art.icon .picture{display:none}
.art.mat .picture{box-sizing:border-box;margin:${String(MAT)}px;width:calc(100% - ${String(2 * MAT)}px);height:calc(100% - ${String(2 * MAT)}px);
border-radius:2px;box-shadow:0 0 0 1px rgb(0 0 0/.85),0 0 0 2px rgb(255 255 255/.12)}
.type{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px 9px;
font:600 11px/1 ${label};letter-spacing:.09em;text-transform:uppercase;color:var(--plate-muted)}
.type span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.mark{width:13px;height:13px;border-radius:3px;flex-shrink:0}
.text{flex:1;min-height:0;overflow:hidden;padding:9px 12px;border-radius:3px;background-color:var(--parchment);
background-image:var(--paper,none);background-size:256px;background-blend-mode:multiply;color:var(--ink);
box-shadow:inset 0 0 0 1px rgb(0 0 0/.28),inset 0 2px 6px rgb(0 0 0/.12);font:400 15px/1.32 ${text};white-space:pre-line}
.foot{display:flex;align-items:center;justify-content:space-between;padding:0 3px;font:600 9.5px/1 ${label};
letter-spacing:.1em;text-transform:uppercase;color:var(--plate-muted)}
.foot kbd{display:inline-flex;align-items:center;gap:3px;padding:3px 8px;border-radius:999px;background:#f2f2f7;color:#15161f;
font:700 11px/1 ${label};letter-spacing:0;text-transform:none}
.nogpu .tilt canvas{display:none}
.nogpu .face{background:conic-gradient(from 210deg,#ffd1e8,#c9f0ff,#e5ffd1,#fff2b8,#e1d1ff,#ffd1e8)}
.nogpu .gold .face{background:conic-gradient(from 210deg,#f7e2a1,#e8c25c,#fff1c4,#d9a93b,#f7e2a1)}
@media (prefers-reduced-motion:reduce){.card{transition:none}}`;
