// Context's settings (settings.html, the extension's options page): which of the watched sites
// are gated (gating.ts). The page is behind a wait of its own (the user: settings that take thirty
// seconds to reach), counted while it's in front (stopwatch.ts), and it locks again whenever it's
// left. j and k (or the arrows) move between the sites; space or return switches one.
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
const open = byId("open");
const sites = byId("sites");

/** A switch for each site, gated or let through. */
async function fill(): Promise<void> {
  const through = await ungated();
  sites.replaceChildren(
    ...APPS.map((app) => {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = !through.includes(app);
      box.addEventListener("change", () => void setGated(app, box.checked));
      label.append(app, box);
      return label;
    }),
  );
}

let waited = new Stopwatch();

function lock(): void {
  waited = new Stopwatch();
  open.hidden = true;
  wait.hidden = false;
}

/** A quarter second on: the wait counted, and the settings shown once it's over. */
function tick(): void {
  if (!open.hidden) return;
  const left = WAIT_MS - waited.tick();
  if (left > 0) {
    wait.textContent = `Settings open in ${String(Math.ceil(left / 1000))}`;
    return;
  }
  wait.hidden = true;
  open.hidden = false;
  void fill().then(() => sites.querySelector("input")?.focus());
}

/** j and k (or the arrows) to the next or last switch; return switches it (space does already). */
function key(e: KeyboardEvent): void {
  if (open.hidden || e.metaKey || e.ctrlKey || e.altKey) return;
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
setInterval(tick, 250);
tick();
