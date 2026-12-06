// Runs on watched sites (sites.ts): videos/posts get a 30s pre-flight (preflight.ts), every link
// clicked on Hacker News gets one too (hnlinks.ts), and feed pages show the reading-list off-ramp
// (offramp.ts). Any 30s wait buys 5 minutes on gated sites (allowance.ts).
import { Allowance } from "./allowance";
import { Gating } from "./gating";
import { hnLinks } from "./hnlinks";
import { offramp } from "./offramp";
import { preflight } from "./preflight";
import { appOf } from "./sites";

const extensionId = (): string | undefined => (chrome.runtime as { id?: string } | undefined)?.id;

function watch(app: string): void {
  const listening = new AbortController();
  const timers: ReturnType<typeof setInterval>[] = [];
  const stop = (): void => {
    listening.abort();
    for (const t of timers) clearInterval(t);
    timers.length = 0;
  };
  const every = (ms: number, fn: () => void): void => {
    timers.push(
      setInterval(() => {
        if (extensionId() === undefined) stop();
        else fn();
      }, ms),
    );
  };
  const tell = async (msg: object): Promise<unknown> => {
    try {
      if (extensionId() === undefined) throw new Error("gone");
      return await chrome.runtime.sendMessage(msg);
    } catch {
      if (extensionId() === undefined) stop();
      return null;
    }
  };
  const site = new Gating(app, listening.signal);
  const allowed = new Allowance(site, listening.signal);
  preflight(tell, allowed, every, listening.signal);
  offramp({ app, allowed }, tell, every, listening.signal);
  every(250, () => {
    allowed.tick();
  });
  if (app === "Hacker News") hnLinks(tell, allowed, every, listening.signal);
}

const app = appOf(location.hostname);
if (app) watch(app);
