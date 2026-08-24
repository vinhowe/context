// The settling clock: hand edits accumulate in a dirty set, and ONE vault-wide quiet
// timer resets on every hand edit. Processing fires only when you've stopped editing
// everywhere — per-file settling would read one note while you're mid-thought in
// another, which is still reading over your shoulder. Quiet across the whole vault
// means you've actually walked away.

const DEFAULT_SETTLE_MS = 15 * 60 * 1000;

/** Vault areas that are machine-owned regions or config — never intake sources. */
const EXCLUDED_PREFIXES = ["gates/", "evidence/", "time-blocks/", "summaries/", "specs/"];
const EXCLUDED_FILES = ["_router.md"];

export function settleExcluded(relPath: string): boolean {
  return (
    EXCLUDED_FILES.includes(relPath) ||
    EXCLUDED_PREFIXES.some((p) => relPath.startsWith(p))
  );
}

export class SettleTracker {
  private dirty = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private onSettle: (paths: string[]) => void,
    private settleMs = Number(process.env.NOTE_AGENT_SETTLE_MS ?? DEFAULT_SETTLE_MS),
  ) {}

  /** A hand edit landed: mark dirty and push the quiet horizon out. */
  touch(relPath: string): void {
    this.dirty.add(relPath);
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.fire(), this.settleMs);
  }

  private fire(): void {
    this.timer = null;
    if (this.dirty.size === 0) return;
    const paths = [...this.dirty];
    this.dirty.clear();
    this.onSettle(paths);
  }

  /** Manual lever: process the dirty set now instead of waiting out the quiet window.
   *  Returns what fired (empty = nothing was dirty). */
  flush(): string[] {
    if (this.timer) clearTimeout(this.timer);
    const paths = [...this.dirty];
    this.fire();
    return paths;
  }
}
