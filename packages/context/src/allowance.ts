// The time a wait buys (the user: thirty seconds' wait every five minutes on one of these sites):
// gone through a wait, five minutes on X, YouTube, Instagram, LinkedIn, Rag and Hacker News, any
// of them, in any tab, counted while one is in front (stopwatch.ts); away from all of them five minutes, what's
// left lapses, so coming back later is another wait. Kept in chrome.storage.local, so every tab sees
// it; the tab in front counts it down, writing it back every couple of seconds, and a tab takes
// another's only if it's newer than its own. A site that isn't gated (gating.ts) is let through
// whatever's left, and its time isn't counted against it.
import { Stopwatch } from "./stopwatch";

const KEY = "allowance";
const ALLOWED_MS = 5 * 60_000;
const AWAY_MS = 5 * 60_000;
const WRITE_MS = 2000;

interface Kept {
  /** What's left of it (ms). */
  left: number;
  /** When it was last counted. */
  at: number;
}

const keptOf = (v: unknown): Kept | null =>
  typeof v === "object" &&
  v !== null &&
  "left" in v &&
  "at" in v &&
  typeof v.left === "number" &&
  typeof v.at === "number"
    ? { left: v.left, at: v.at }
    : null;

/** Whether the page's site is gated, once that's known (gating.ts). */
interface Gated {
  readonly ready: boolean;
  readonly gated: boolean;
}

export class Allowance {
  private kept: Kept = { left: 0, at: 0 };
  private known = false;
  private counted = 0;
  private written = 0;

  constructor(
    private readonly site: Gated,
    signal: AbortSignal,
    private readonly front = new Stopwatch(),
  ) {
    const changed = (changes: Record<string, chrome.storage.StorageChange>, area: string): void => {
      const k = area === "local" ? keptOf(changes[KEY]?.newValue) : null;
      if (k && k.at > this.kept.at) this.kept = k;
    };
    chrome.storage.onChanged.addListener(changed);
    signal.addEventListener("abort", () => {
      chrome.storage.onChanged.removeListener(changed);
    });
    void chrome.storage.local.get(KEY).then((got) => {
      const k = keptOf(got[KEY]);
      if (k && k.at > this.kept.at) this.kept = k;
      this.known = true;
    });
  }

  /** Read from storage, and the gating: until then, nothing can say whether a page is let through. */
  get ready(): boolean {
    return this.known && this.site.ready;
  }

  /** Whether the page's site is gated at all. */
  get gated(): boolean {
    return this.site.gated;
  }

  /** Let through: the site isn't gated, or there's time left. */
  free(): boolean {
    return this.ready && (!this.site.gated || this.left());
  }

  /** Time left, and not lapsed. */
  private left(): boolean {
    return this.kept.left > 0 && Date.now() - this.kept.at < AWAY_MS;
  }

  /** Five minutes from now. */
  async grant(): Promise<void> {
    this.kept = { left: ALLOWED_MS, at: Date.now() };
    await this.write();
  }

  /** A quarter second on: counted down while this page is in front, on a gated site. */
  tick(): void {
    const counted = this.front.tick();
    const by = counted - this.counted;
    this.counted = counted;
    if (by <= 0 || !this.ready || !this.site.gated || !this.left()) return;
    const now = Date.now();
    this.kept = { left: Math.max(0, this.kept.left - by), at: now };
    if (this.kept.left === 0 || now - this.written > WRITE_MS) void this.write();
  }

  private async write(): Promise<void> {
    this.written = Date.now();
    try {
      await chrome.storage.local.set({ [KEY]: this.kept });
    } catch {
      // (the extension reloaded under the page: this copy is done)
    }
  }
}
