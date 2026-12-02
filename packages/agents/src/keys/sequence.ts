/**
 * Key sequences and counts, as a pure step function. No binding is a prefix of another (the tests
 * hold the table to that), so a sequence is complete the moment it matches and nothing waits on a
 * timeout.
 */
import type { Action, Binding } from "./keymap";

export interface Pending {
  /** Digits typed before the keys, as in `12j`. */
  readonly count: string;
  readonly keys: readonly string[];
}

export const EMPTY: Pending = { count: "", keys: [] };

export type Step =
  /** A binding matched. `count` is the typed count, or 1. */
  | {
      readonly kind: "run";
      readonly action: Action;
      readonly count: number;
      readonly binding: Binding;
    }
  /** The key started or continued a sequence or a count. */
  | { readonly kind: "pending"; readonly pending: Pending }
  /** Nothing matched; whatever was pending is dropped, as vim drops `gx`. */
  | { readonly kind: "none" };

const MAX_COUNT = 999;

/** A digit starts or extends a count, before any key of a binding; a lone `0` is not a count. */
const countKey = (pending: Pending, key: string) =>
  pending.keys.length === 0 && /^[0-9]$/.test(key) && (key !== "0" || pending.count !== "");

export function step(bindings: readonly Binding[], pending: Pending, key: string, allowCount = true): Step {
  if (allowCount && countKey(pending, key)) {
    return { kind: "pending", pending: { count: pending.count + key, keys: [] } };
  }
  const keys = [...pending.keys, key];
  const candidates = bindings.filter((binding) => startsWith(binding.keys, keys));
  const exact = candidates.findLast((binding) => binding.keys.length === keys.length);
  if (exact) {
    const typed = pending.count === "" ? 1 : Math.min(Number(pending.count), MAX_COUNT);
    return { kind: "run", action: exact.action, count: exact.count ? typed : 1, binding: exact };
  }
  return candidates.length > 0 ? { kind: "pending", pending: { count: pending.count, keys } } : { kind: "none" };
}

/** Whether `key` could start or continue a binding: Ctrl keys that cannot go to the browser. */
export function claims(bindings: readonly Binding[], pending: Pending, key: string): boolean {
  const keys = [...pending.keys, key];
  return bindings.some((binding) => startsWith(binding.keys, keys));
}

function startsWith(keys: readonly string[], prefix: readonly string[]): boolean {
  if (prefix.length > keys.length) return false;
  return prefix.every((key, index) => keys[index] === key);
}

/** How the status line shows what is pending: `3g`. */
export function describePending(pending: Pending): string {
  return pending.count + pending.keys.join("");
}
