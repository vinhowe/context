/**
 * Key sequences and vim counts, as a pure step function. Supports both prefix-free tables
 * (resolving immediately on exact match) and ambiguous-prefix tables (reporting `exact` alongside
 * `pending` so callers with a disambiguation timer can wait briefly for a longer chord).
 */

export interface KeySequenceBinding {
  readonly keys: readonly string[];
  readonly count?: boolean | undefined;
}

export interface Pending {
  /** Digits typed before the keys, as in `12j`. */
  readonly count: string;
  readonly keys: readonly string[];
}

export const EMPTY: Pending = { count: "", keys: [] };

const MAX_COUNT = 999;

export type Step<B extends KeySequenceBinding> =
  /** A binding matched unambiguously. `count` is the typed count, or 1. */
  | { readonly kind: "run"; readonly count: number; readonly binding: B }
  /** The key started or continued a sequence or count (`exact` is set when an ambiguous shorter binding also matched). */
  | { readonly kind: "pending"; readonly pending: Pending; readonly exact?: B | undefined }
  /** Nothing matched; whatever was pending is dropped, as vim drops `gx`. */
  | { readonly kind: "none" };

/** A digit starts or extends a count, before any key of a binding; a lone `0` is not a count. */
export function isCountDigit(count: string, key: string): boolean {
  return /^[0-9]$/.test(key) && (key !== "0" || count !== "");
}

/** Parse a pending count string (empty -> 1, clamped to MAX_COUNT). */
export function parseCount(count: string): number {
  return count === "" ? 1 : Math.min(Number(count), MAX_COUNT);
}

function startsWith(keys: readonly string[], prefix: readonly string[]): boolean {
  if (prefix.length > keys.length) return false;
  return prefix.every((key, index) => keys[index] === key);
}

export function step<B extends KeySequenceBinding>(
  bindings: readonly B[],
  pending: Pending,
  key: string,
  allowCount = true,
): Step<B> {
  if (allowCount && pending.keys.length === 0 && isCountDigit(pending.count, key)) {
    return { kind: "pending", pending: { count: pending.count + key, keys: [] } };
  }
  const keys = [...pending.keys, key];
  const candidates = bindings.filter((binding) => startsWith(binding.keys, keys));
  const exact = candidates.findLast((binding) => binding.keys.length === keys.length);
  const hasLonger = candidates.some((binding) => binding.keys.length > keys.length);
  if (exact && !hasLonger) {
    return { kind: "run", count: exact.count ? parseCount(pending.count) : 1, binding: exact };
  }
  if (hasLonger) {
    return { kind: "pending", pending: { count: pending.count, keys }, exact };
  }
  return { kind: "none" };
}

/** Whether `key` could start or continue a binding: Ctrl keys that cannot go to the browser. */
export function claims<B extends KeySequenceBinding>(bindings: readonly B[], pending: Pending, key: string): boolean {
  const keys = [...pending.keys, key];
  return bindings.some((binding) => startsWith(binding.keys, keys));
}

/** How the status line shows what is pending: `3g`. */
export function describePending(pending: Pending): string {
  return pending.count + pending.keys.join("");
}
