// Today's time on the app, over the page, made to be unpleasant on purpose (the user's word: more
// conspicuous, and gross): a bile-colored pill at the bottom that grows with the day's time, and a
// cast over the whole page that deepens with it, its colors washed out, turned bile-green and
// muddied darker, none for the first minute, at its worst from 20 minutes on. In a shadow root of its own so the site's styles can't reach it
// (nor it theirs), never in the way of a click, out of sight in fullscreen. "23m on X today".

const CSS = `:host{all:initial}
.layer{position:fixed;inset:0;pointer-events:none;opacity:0}
.wash{z-index:2147483644;mix-blend-mode:saturation;background:rgb(128 128 128)}
.bile{z-index:2147483645;mix-blend-mode:color;background:rgb(146 150 44)}
.murk{z-index:2147483646;mix-blend-mode:multiply;background:rgb(160 132 52)}
.pill{position:fixed;left:50%;bottom:18px;transform:translateX(-50%) scale(var(--grow,1));transform-origin:50% 100%;
z-index:2147483647;pointer-events:none;padding:7px 16px;border-radius:999px;
background:rgb(173 178 52);color:rgb(58 44 12);border:2px solid rgb(104 86 26);
box-shadow:0 3px 14px rgb(60 50 10/.45);font:700 15px/1.2 -apple-system,system-ui,sans-serif;
font-variant-numeric:tabular-nums;white-space:nowrap}
.try{position:fixed;right:14px;bottom:18px;z-index:2147483647;pointer-events:auto;cursor:pointer;
padding:4px 10px;border-radius:999px;border:1px solid rgb(104 86 26);background:rgb(250 248 230);
color:rgb(58 44 12);font:600 12px/1.2 -apple-system,system-ui,sans-serif}
[hidden]{display:none}`;

/** Before this much of the day, nothing; from `WORST_MS` on, the worst of it. */
const CLEAN_MS = 60_000;
const WORST_MS = 20 * 60_000;
/** Each layer at its worst (wash: how much color goes; bile: how green it turns; murk: how dark),
 *  and how much bigger the pill gets. */
const WORST = { wash: 0.75, bile: 0.55, murk: 0.6 };
const GROW_MAX = 0.6;

/** "40s", "23m", "1h 5m". */
export function spent(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${String(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${String(m)}m`;
  return m % 60 ? `${String(Math.floor(m / 60))}h ${String(m % 60)}m` : `${String(m / 60)}h`;
}

/** How far gone the day is on the app: 0 for the first minute, 1 from 20 minutes on. */
export function gone(ms: number): number {
  return Math.min(1, Math.max(0, (ms - CLEAN_MS) / (WORST_MS - CLEAN_MS)));
}

/** The pill and the cast: put on the page once, then told the day's time, until taken off. "Show
 *  worst" (for now, while it's tuned) shows the cast at its worst until pressed again. */
export function overlay(app: string): { say: (ms: number) => void; gone: () => number; remove: () => void } {
  const host = document.createElement("context-today");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const layers = (Object.keys(WORST) as (keyof typeof WORST)[]).map((k) => {
    const el = document.createElement("div");
    el.className = `layer ${k}`;
    return [k, el] as const;
  });
  const pill = document.createElement("div");
  pill.className = "pill";
  const worst = document.createElement("button");
  worst.className = "try";
  let showWorst = false;
  let last = 0;
  root.append(style, ...layers.map(([, el]) => el), pill, worst);
  document.documentElement.append(host);
  const say = (ms: number): void => {
    last = ms;
    const away = document.fullscreenElement !== null;
    for (const el of [pill, worst, ...layers.map(([, l]) => l)]) el.hidden = away;
    const g = showWorst ? 1 : gone(ms);
    for (const [k, el] of layers) el.style.opacity = String(g * WORST[k]);
    pill.style.setProperty("--grow", String(1 + g * GROW_MAX));
    pill.textContent = `${spent(ms)} on ${app} today`;
    worst.textContent = showWorst ? "Show now" : "Show worst";
  };
  worst.addEventListener("click", () => {
    showWorst = !showWorst;
    say(last);
  });
  return {
    say,
    /** How far gone it shows now (at the worst while "Show worst" is on). */
    gone: () => (showWorst ? 1 : gone(last)),
    remove: () => {
      host.remove();
    },
  };
}
