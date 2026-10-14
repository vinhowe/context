// Runs on the watched sites (sites.ts; the manifest matches the same): a look is time this page is
// in front (visible, its window the key one) with something happening, scrolling, typing, pointing,
// or a video playing (looking.ts). What it sees goes to the service worker, which sends it on.
// Built as a classic script (no imports at runtime): content scripts can't be modules.
import { Looker } from "./looking";
import { appOf } from "./sites";

const INPUT = ["scroll", "wheel", "keydown", "pointermove", "pointerdown", "touchstart"];
const TICK_MS = 5000;

const seen = (): boolean => document.visibilityState === "visible" && document.hasFocus();
const playing = (): boolean =>
  [...document.querySelectorAll("video")].some((v) => !v.paused && !v.ended && v.readyState > 2);

function watch(app: string): void {
  const looker = new Looker(
    app,
    (s) => {
      chrome.runtime.sendMessage({ type: "look", ...s }).catch(() => undefined); // reloading: lost
    },
    () => crypto.randomUUID(),
  );
  const poke = (): void => {
    if (seen()) looker.active(Date.now());
  };
  for (const ev of INPUT) addEventListener(ev, poke, { capture: true, passive: true });
  setInterval(() => {
    if (seen() && playing()) looker.active(Date.now());
    looker.tick(Date.now());
  }, TICK_MS);
  const away = (): void => {
    looker.away(Date.now());
  };
  document.addEventListener("visibilitychange", () => {
    if (!seen()) away();
  });
  addEventListener("blur", away);
  addEventListener("pagehide", away);
}

const app = appOf(location.hostname);
if (app) watch(app);
