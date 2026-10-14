// Today's time on the app, over the page: a small pill at the bottom, in its own shadow root so
// the site's styles can't reach it (nor it theirs), never in the way of a click, and out of sight in
// fullscreen. "23m on X today".

const CSS = `:host{all:initial}
div{position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483647;pointer-events:none;
padding:5px 11px;border-radius:999px;background:rgb(24 24 27/.82);color:rgb(244 244 245/.92);
border:1px solid rgb(255 255 255/.12);box-shadow:0 2px 10px rgb(0 0 0/.3);
font:500 12px/1.2 -apple-system,system-ui,sans-serif;font-variant-numeric:tabular-nums;white-space:nowrap}
div[hidden]{display:none}`;

/** "40s", "23m", "1h 5m". */
export function spent(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${String(s)}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${String(m)}m`;
  return m % 60 ? `${String(Math.floor(m / 60))}h ${String(m % 60)}m` : `${String(m / 60)}h`;
}

/** The pill: put on the page once, then told what to say, until it's taken off. */
export function overlay(app: string): { say: (ms: number) => void; remove: () => void } {
  const host = document.createElement("context-today");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const pill = document.createElement("div");
  root.append(style, pill);
  document.documentElement.append(host);
  return {
    say: (ms) => {
      pill.hidden = document.fullscreenElement !== null;
      pill.textContent = `${spent(ms)} on ${app} today`;
    },
    remove: () => {
      host.remove();
    },
  };
}
