// The time a wait buys (the user: thirty seconds' wait every five minutes on one of these sites):
// gone through a wait, five minutes on X, YouTube, Instagram and LinkedIn, any of them, in any tab,
// counted while one is in front (stopwatch.ts); away from all of them five minutes, what's left
// lapses, so coming back later is another wait. Kept in chrome.storage.local, so every tab sees
// it; the tab in front counts it down, writing it back every couple of seconds, and a tab takes
// another's only if it's newer than its own.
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

export class Allowance {
  private kept: Kept = { left: 0, at: 0 };
  private known = false;
  private counted = 0;
  private written = 0;

  constructor(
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

  /** Read from storage: until then, nothing can say whether a page is let through. */
  get ready(): boolean {
    return this.known;
  }

  /** Time left, and not lapsed. */
  free(): boolean {
    return this.known && this.kept.left > 0 && Date.now() - this.kept.at < AWAY_MS;
  }

  /** Five minutes from now. */
  async grant(): Promise<void> {
    this.kept = { left: ALLOWED_MS, at: Date.now() };
    await this.write();
  }

  /** A quarter second on: counted down while this page is in front. */
  tick(): void {
    const counted = this.front.tick();
    const by = counted - this.counted;
    this.counted = counted;
    if (by <= 0 || !this.free()) return;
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
