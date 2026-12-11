// Vim-style key sequences for the app's own normal mode (editors handle their own keys).
import { KeySequenceRunner, parseKeys } from "@context/ui/keys";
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
  private readonly runner: KeySequenceRunner<ParsedBinding>;

  constructor(
    bindings: () => Bindings,
    onPending: (pending: string) => void,
    onRun: (b: Binding, seq: string) => void = () => undefined,
  ) {
    this.runner = new KeySequenceRunner(
      () => parsedOf(bindings()),
      (entry) => {
        onRun(entry.binding, entry.seq);
        entry.binding.run();
      },
      onPending,
    );
  }

  feed(tok: string): boolean {
    return this.runner.feed(tok);
  }

  reset(): void {
    this.runner.reset();
  }
}
