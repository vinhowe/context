// Context's settings (settings.html, the extension's options page): which of the watched sites
// are gated (gating.ts). Gating one is at once; letting one through is behind a wait (the user:
// blocking without waiting, unblocking takes thirty seconds), counted while the page is in front
// (stopwatch.ts), and the page locks again whenever it's left. j and k (or the arrows) move
// between the sites; space or return switches one.
import { setGated, ungated } from "./gating";
import { APPS } from "./sites";
import { Stopwatch } from "./stopwatch";

const WAIT_MS = 30_000;

const byId = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`settings.html has no #${id}`);
  return el;
};

const wait = byId("wait");
const sites = byId("sites");

let waited = new Stopwatch();
let locked = true;

/** A switch for each site, gated or let through; while it's locked, a gated one stays on. */
async function fill(): Promise<void> {
  const through = await ungated();
  sites.replaceChildren(
    ...APPS.map((app) => {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !through.includes(app);
      box.addEventListener("click", (e) => {
        if (locked && !box.checked) e.preventDefault();
      });
      box.addEventListener("change", () => void setGated(app, box.checked));
      label.append(app, box);
      return label;
    }),
  );
}

function lock(): void {
  waited = new Stopwatch();
  locked = true;
  document.body.classList.add("locked");
}

/** A quarter second on: the wait counted, and switching off allowed once it's over. */
function tick(): void {
  if (!locked) return;
  const left = WAIT_MS - waited.tick();
  wait.textContent = `Switch off in ${String(Math.ceil(left / 1000))}`;
  if (left > 0) return;
  locked = false;
  document.body.classList.remove("locked");
}

/** j and k (or the arrows) to the next or last switch; return switches it (space does already). */
function key(e: KeyboardEvent): void {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const boxes = [...sites.querySelectorAll("input")];
  const at = boxes.findIndex((b) => b === document.activeElement);
  const by = { j: 1, ArrowDown: 1, k: -1, ArrowUp: -1 }[e.key];
  if (by !== undefined) boxes[Math.min(boxes.length - 1, Math.max(0, at + by))]?.focus();
  else if (e.key === "Enter") boxes[at]?.click();
  else return;
  e.preventDefault();
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") lock();
});
addEventListener("keydown", key);
lock();
setInterval(tick, 250);
tick();
void fill().then(() => sites.querySelector("input")?.focus());
