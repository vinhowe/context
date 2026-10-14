// The day's time on the app, over the page: a white pill at the bottom, "23m on X today", in a
// shadow root of its own so the site's styles can't reach it (nor it the site's), never in the way
// of a click; in fullscreen it steps aside.

const CSS = `:host{all:initial}
.pill{position:fixed;left:50%;bottom:18px;transform:translateX(-50%) scale(1.6);transform-origin:50% 100%;
z-index:2147483647;pointer-events:none;padding:7px 16px;border-radius:999px;
background:#fff;color:#18181b;border:1px solid rgb(0 0 0/.12);
box-shadow:0 3px 14px rgb(0 0 0/.25);font:700 15px/1.2 -apple-system,system-ui,sans-serif;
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
  const pill = document.createElement("div");
  pill.className = "pill";
  root.append(style, pill);
  document.documentElement.append(host);
  return {
    say: (ms) => {
      host.hidden = document.fullscreenElement !== null;
      pill.textContent = `${spent(ms)} on ${app} today`;
    },
    remove: () => {
      host.remove();
    },
  };
}
