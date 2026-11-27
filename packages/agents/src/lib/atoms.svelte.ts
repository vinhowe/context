/**
 * Svelte 5 binding for Effect atoms: the whole equivalent of @effect/atom-react's useAtomValue.
 *
 * `read(atom)` returns the atom's current value and, inside an effect or template, re-runs that
 * reader when the atom changes. The registry subscription starts with the first reader and stops
 * with the last, which is also what keeps a server stream open only while something shows it.
 */
import { AtomRegistry, type Atom } from "effect/reactivity";
import { createSubscriber } from "svelte/reactivity";

export const registry = AtomRegistry.make();

const readers = new WeakMap<Atom.Atom<unknown>, () => void>();

export function read<A>(atom: Atom.Atom<A>): A {
  let track = readers.get(atom);
  if (track === undefined) {
    track = createSubscriber((update) => registry.subscribe(atom, update));
    readers.set(atom, track);
  }
  track();
  return registry.get(atom);
}
