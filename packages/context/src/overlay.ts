// Today's time on the app, over the page, made to be unpleasant on purpose (the user's word: more
// conspicuous, and gross): a bile-colored pill at the bottom that grows with the day's time, and a
// dingy yellow-brown cast over the whole page that deepens with it, none for the first few minutes,
// at its worst from an hour on. In a shadow root of its own so the site's styles can't reach it
// (nor it theirs), never in the way of a click, out of sight in fullscreen. "23m on X today".

const CSS = `:host{all:initial}
.cast{position:fixed;inset:0;z-index:2147483646;pointer-events:none;mix-blend-mode:multiply;
background:rgb(150 128 30);opacity:0}
.pill{position:fixed;left:50%;bottom:18px;transform:translateX(-50%) scale(var(--grow,1));transform-origin:50% 100%;
z-index:2147483647;pointer-events:none;padding:7px 16px;border-radius:999px;
background:rgb(173 178 52);color:rgb(58 44 12);border:2px solid rgb(104 86 26);
box-shadow:0 3px 14px rgb(60 50 10/.45);font:700 15px/1.2 -apple-system,system-ui,sans-serif;
font-variant-numeric:tabular-nums;white-space:nowrap}
[hidden]{display:none}`;

/** Before this much of the day, no cast; from `WORST_MS` on, the worst of it. */
const CLEAN_MS = 5 * 60_000;
const WORST_MS = 60 * 60_000;
/** The cast at its worst, and how much bigger the pill gets. */
const CAST_MAX = 0.55;
const GROW_MAX = 0.6;

/** "40s", "23m", "1h 5m". */
export function spent(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${String(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${String(m)}m`;
  return m % 60 ? `${String(Math.floor(m / 60))}h ${String(m % 60)}m` : `${String(m / 60)}h`;
}

/** How far gone the day is on the app: 0 for the first few minutes, 1 from an hour on. */
export function gone(ms: number): number {
  return Math.min(1, Math.max(0, (ms - CLEAN_MS) / (WORST_MS - CLEAN_MS)));
}

/** The pill and the cast: put on the page once, then told the day's time, until taken off. */
export function overlay(app: string): { say: (ms: number) => void; remove: () => void } {
  const host = document.createElement("context-today");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const cast = document.createElement("div");
  cast.className = "cast";
  const pill = document.createElement("div");
  pill.className = "pill";
  root.append(style, cast, pill);
  document.documentElement.append(host);
  return {
    say: (ms) => {
      const away = document.fullscreenElement !== null;
      pill.hidden = away;
      cast.hidden = away;
      const g = gone(ms);
      cast.style.opacity = String(g * CAST_MAX);
      pill.style.setProperty("--grow", String(1 + g * GROW_MAX));
      pill.textContent = `${spent(ms)} on ${app} today`;
    },
    remove: () => {
      host.remove();
    },
  };
}
