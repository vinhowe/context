// The day's time on the app, over the page, and the page made unpleasant on purpose, all of it at
// once, from the first second (the user: gross, fried, no slow boil): piss-yellow and burnt orange
// blended over the page, and the lot filtered to blown-out contrast and color (a layer over them
// that filters what's behind, so what's above it, the cover (shield.ts) and the pill, stay their own
// colors), and a bile-colored pill at the bottom, "23m on X today". The layers are in a shadow root
// of their own so the site's styles can't reach them (nor they the site's), never in the way of a
// click; in fullscreen it all steps aside.

/** The whole page, fried: contrast and color pushed past sense, and dimmed (it glared). */
const FRY = "contrast(1.9) saturate(3.4) brightness(0.6)";

const CSS = `:host{all:initial}
.layer{position:fixed;inset:0;pointer-events:none}
.piss{z-index:2147483643;mix-blend-mode:multiply;background:rgb(255 214 40);opacity:.8}
.burn{z-index:2147483644;mix-blend-mode:overlay;background:rgb(255 96 0);opacity:.55}
.fry{z-index:2147483645;backdrop-filter:${FRY}}
.pill{position:fixed;left:50%;bottom:18px;transform:translateX(-50%) scale(1.6);transform-origin:50% 100%;
z-index:2147483647;pointer-events:none;padding:7px 16px;border-radius:999px;
background:rgb(173 178 52);color:rgb(58 44 12);border:2px solid rgb(104 86 26);
box-shadow:0 3px 14px rgb(60 50 10/.45);font:700 15px/1.2 -apple-system,system-ui,sans-serif;
font-variant-numeric:tabular-nums;white-space:nowrap}
[hidden]{display:none}`;

/** "40s", "23m", "1h 5m". */
export function spent(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${String(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${String(m)}m`;
  return m % 60 ? `${String(Math.floor(m / 60))}h ${String(m % 60)}m` : `${String(m / 60)}h`;
}

/** Put on the page once, then told the day's time, until taken off. */
export function overlay(app: string): { say: (ms: number) => void; remove: () => void } {
  const host = document.createElement("context-today");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const layers = ["fry", "piss", "burn"].map((k) => {
    const el = document.createElement("div");
    el.className = `layer ${k}`;
    return el;
  });
  const pill = document.createElement("div");
  pill.className = "pill";
  root.append(style, ...layers, pill);
  document.documentElement.append(host);
  return {
    say: (ms) => {
      const away = document.fullscreenElement !== null;
      host.hidden = away;
      pill.textContent = `${spent(ms)} on ${app} today`;
    },
    remove: () => {
      host.remove();
    },
  };
}
