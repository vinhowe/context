// Sets and maps made once and only read (a derivation's value): plain ones, said read-only, as the
// lint's rule for state asks of anything mutable made in a rune module.

export const setOf = <T>(xs: Iterable<T> = []): ReadonlySet<T> => new Set(xs);

export const mapOf = <K, V>(xs: Iterable<readonly [K, V]> = []): ReadonlyMap<K, V> => new Map(xs);
