// The pre-flight's cover (preflight.ts for a video or a post, hnlinks.ts for a link on Hacker
// News): over the page, its title, and a choice: Stash for later (S), Now after thirty seconds (N), or
// Back (B, Esc). In a shadow root of its own, in the system's light or dark.

export const WAIT_MS = 30_000;

const CSS = `:host{all:initial}
.cover{position:fixed;inset:0;z-index:2147483646;display:flex;flex-direction:column;align-items:center;justify-content:center;
gap:16px;padding:24px;background:#fff;color:#18181b;font:500 15px/1.4 -apple-system,system-ui,sans-serif;text-align:center}
@media (prefers-color-scheme:dark){.cover{background:#000;color:#f4f4f5}}
.cover[hidden]{display:none}
.title{max-width:560px;font-size:17px;font-weight:600}
.row{display:flex;gap:10px}
button{font:600 14px/1 -apple-system,system-ui,sans-serif;padding:9px 16px;border-radius:8px;cursor:pointer;
border:1px solid currentColor;background:transparent;color:inherit}
button.first{background:currentColor}button.first span{color:#fff;mix-blend-mode:difference}
kbd{font:inherit;opacity:.6;margin-left:6px}
small{opacity:.6;font-size:12px}`;

export interface Cover {
  show: (title: string, waiting: number | null) => void;
  hide: () => void;
  note: (words: string) => void;
  up: () => boolean;
  /** Taken off the page for good (this copy of the script has stopped). */
  remove: () => void;
}

export function cover(onStash: () => void, onNow: () => void, onBack: () => void): Cover {
  const host = document.createElement("context-preflight");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = CSS;
  const div = document.createElement("div");
  div.className = "cover";
  div.hidden = true;
  const title = document.createElement("div");
  title.className = "title";
  const stash = document.createElement("button");
  stash.className = "first";
  stash.innerHTML = "<span>Stash for later<kbd>S</kbd></span>";
  const now = document.createElement("button");
  const back = document.createElement("button");
  back.innerHTML = "<span>Back<kbd>B</kbd></span>";
  const hint = document.createElement("small");
  const row = document.createElement("div");
  row.className = "row";
  row.append(stash, now, back);
  div.append(title, row, hint);
  root.append(style, div);
  document.documentElement.append(host);
  stash.addEventListener("click", onStash);
  now.addEventListener("click", onNow);
  back.addEventListener("click", onBack);
  return {
    // Drawn four times a second, so only what's changed is touched: a label put in again under
    // the pointer, between its press and its release, loses the click.
    show: (t, waiting) => {
      div.hidden = false;
      if (title.textContent !== t) title.textContent = t;
      now.disabled = waiting !== null;
      const label =
        waiting === null
          ? `<span>Now, after ${String(WAIT_MS / 1000)} seconds<kbd>N</kbd></span>`
          : `<span>Now, in ${String(Math.ceil(waiting / 1000))}</span>`;
      if (now.innerHTML !== label) now.innerHTML = label;
    },
    hide: () => {
      div.hidden = true;
      hint.textContent = "";
    },
    note: (words) => {
      hint.textContent = words;
    },
    up: () => !div.hidden,
    remove: () => {
      host.remove();
    },
  };
}

/** Typing goes into it: a field, or text that can be edited. */
const typing = (t: EventTarget | null): boolean =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

/** A key a cover may take as its own: on its own (with ⌘, ⌃ or ⌥ it's the browser's or the
 *  system's, as ⌘L is), and not typed into a field. A cover takes only its own keys; the rest go
 *  on as ever. */
export const plainKey = (e: KeyboardEvent): boolean => !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e.target);

/** The keys the cover takes, and what each does. */
const KEYS: Partial<Record<string, "stash" | "now" | "back">> = {
  s: "stash",
  S: "stash",
  n: "now",
  N: "now",
  b: "back",
  B: "back",
  Escape: "back",
};

/** Bind cover keyboard shortcuts and abort-driven DOM cleanup shared by preflight and HN links. */
export function wireCover(
  cov: Cover,
  actions: { stash: () => void; now: () => void; back: () => void },
  signal: AbortSignal,
): void {
  signal.addEventListener("abort", () => cov.remove());
  addEventListener(
    "keydown",
    (e) => {
      const what = KEYS[e.key];
      if (!cov.up() || !what || !plainKey(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      actions[what]();
    },
    { capture: true, signal },
  );
}
