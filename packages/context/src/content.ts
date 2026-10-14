// Runs on the watched sites (sites.ts; the manifest matches the same): a look is time this page is
// in front (visible, Chrome the key window) with something happening, scrolling, typing, pointing,
// or a video playing (looking.ts). What it sees goes to the service worker, which sends it on;
// today's time on the app shows over the page (overlay.ts).
// Built as a classic script (no imports at runtime): content scripts can't be modules.
import { Looker } from "./looking";
import { overlay } from "./overlay";
import { appOf } from "./sites";

/** How often the other tabs' time is asked again (the page's own look counts live). */
const ASK_MS = 15_000;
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
  showToday(app, looker);
}

/** Today's time on the app over the page: every tab's looks, kept by the service worker, and this
 *  page's own as it goes, each second. */
function showToday(app: string, looker: Looker): void {
  const say = overlay(app);
  let rest = 0;
  let asked: string | null | undefined;
  const ask = (except: string | null): void => {
    asked = except;
    chrome.runtime
      .sendMessage({ type: "total", app, except })
      .then((ms: unknown) => {
        if (typeof ms === "number") rest = ms;
      })
      .catch(() => undefined);
  };
  let since = 0;
  setInterval(() => {
    const now = Date.now();
    const mine = looker.current(now);
    if ((mine?.id ?? null) !== asked || now - since > ASK_MS) {
      since = now;
      ask(mine?.id ?? null);
    }
    say(rest + (mine?.ms ?? 0));
  }, 1000);
}

const app = appOf(location.hostname);
if (app) watch(app);
