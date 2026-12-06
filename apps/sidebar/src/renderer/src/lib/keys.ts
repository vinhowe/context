// Vim-style key sequences for the app's own normal mode (editors handle their own keys).
import { EMPTY, parseKeys, step, type Pending } from "@context/ui/keys";
import type { Feature } from "$shared/features";

/** What a key sequence does, and the feature that is (features.ts). */
export interface Binding {
  f: Feature;
  run: () => void;
}
export type Bindings = Record<string, Binding>;

interface ParsedBinding {
  readonly seq: string;
  readonly keys: readonly string[];
  readonly binding: Binding;
}

const parsedCache = new WeakMap<Bindings, readonly ParsedBinding[]>();

function parsedOf(bindings: Bindings): readonly ParsedBinding[] {
  let parsed = parsedCache.get(bindings);
  if (!parsed) {
    parsed = Object.entries(bindings).map(([seq, binding]) => ({ seq, keys: parseKeys(seq), binding }));
    parsedCache.set(bindings, parsed);
  }
  return parsed;
}

/** Accumulates tokens until they name a binding (or can't). Ambiguous prefixes wait briefly.
 *  onRun hears each binding as it runs, with the sequence that ran it. */
export class KeySeq {
  private pending: Pending = EMPTY;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private bindings: () => Bindings,
    private onPending: (pending: string) => void,
    private onRun: (b: Binding, seq: string) => void = () => undefined,
  ) {}

  private run(entry: ParsedBinding): void {
    this.onRun(entry.binding, entry.seq);
    entry.binding.run();
  }

  feed(tok: string): boolean {
    const result = step(parsedOf(this.bindings()), this.pending, tok, false);
    this.clearTimer();
    if (result.kind === "run") {
      this.reset();
      this.run(result.binding);
      return true;
    }
    if (result.kind === "pending") {
      this.pending = result.pending;
      this.onPending(result.pending.keys.join(""));
      const exact = result.exact;
      this.timer = setTimeout(() => {
        this.reset();
        if (exact) this.run(exact);
      }, 900);
      return true;
    }
    const hadPrefix = this.pending.keys.length > 0;
    this.reset();
    return hadPrefix && tok === "<Esc>";
  }

  reset(): void {
    this.clearTimer();
    this.pending = EMPTY;
    this.onPending("");
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
