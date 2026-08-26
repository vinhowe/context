// The settling clock: hand edits accumulate in a dirty set, and ONE vault-wide quiet
// timer resets on every hand edit. Processing fires only when you've stopped editing
// everywhere — per-file settling would read one note while you're mid-thought in
// another, which is still reading over your shoulder. Quiet across the whole vault
// means you've actually walked away.

const DEFAULT_SETTLE_MS = 15 * 60 * 1000;

/** Vault areas that are machine-owned regions or config — never intake sources. */
const EXCLUDED_PREFIXES = ["gates/", "evidence/", "time-blocks/", "summaries/", "specs/"];
const EXCLUDED_FILES = ["_router.md", "overlay transcripts.md"];

export function settleExcluded(relPath: string): boolean {
  return (
    EXCLUDED_FILES.includes(relPath) ||
    EXCLUDED_PREFIXES.some((p) => relPath.startsWith(p))
  );
}

/** What the overlay shows ambiently: which notes are waiting, how much changed, when. */
export interface SettleState {
  files: { path: string; added: number; removed: number }[];
  /** ISO time the quiet window elapses (null when nothing is dirty). */
  fireAt: string | null;
}

export class SettleTracker {
  /** Dirty paths with their line-delta since the last settle (GitHub-style +/−). */
  private dirty = new Map<string, { added: number; removed: number }>();
  private timer: NodeJS.Timeout | null = null;
  private fireAtMs: number | null = null;
  onChange: ((state: SettleState) => void) | null = null;

  constructor(
    private onSettle: (paths: string[]) => void,
    private settleMs = Number(process.env.NOTE_AGENT_SETTLE_MS ?? DEFAULT_SETTLE_MS),
  ) {}

  /** A hand edit landed: mark dirty (with its delta) and push the quiet horizon out. */
  touch(relPath: string, delta: { added: number; removed: number } = { added: 0, removed: 0 }): void {
    this.dirty.set(relPath, delta);
    if (this.timer) clearTimeout(this.timer);
    this.fireAtMs = Date.now() + this.settleMs;
    this.timer = setTimeout(() => this.fire(), this.settleMs);
    this.onChange?.(this.state());
  }

  state(): SettleState {
    return {
      files: [...this.dirty].map(([path, d]) => ({ path, ...d })),
      fireAt: this.dirty.size && this.fireAtMs ? new Date(this.fireAtMs).toISOString() : null,
    };
  }

  private fire(): void {
    this.timer = null;
    this.fireAtMs = null;
    if (this.dirty.size === 0) return;
    const paths = [...this.dirty.keys()];
    this.dirty.clear();
    this.onChange?.(this.state());
    this.onSettle(paths);
  }

  /** Manual lever: process the dirty set now instead of waiting out the quiet window.
   *  Returns what fired (empty = nothing was dirty). */
  flush(): string[] {
    if (this.timer) clearTimeout(this.timer);
    const paths = [...this.dirty.keys()];
    this.fire();
    return paths;
  }
}
