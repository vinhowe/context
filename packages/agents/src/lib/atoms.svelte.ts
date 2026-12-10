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

const UNSET = Symbol("unset");

interface AtomReader {
  readonly track: () => void;
  setLast: (value: unknown) => void;
}

const readers = new WeakMap<Atom.Atom<unknown>, AtomReader>();

export function read<A>(atom: Atom.Atom<A>): A {
  let entry = readers.get(atom);
  if (entry === undefined) {
    let lastValue: unknown = UNSET;
    const track = createSubscriber((update) => {
      let alive = true;
      const unsub = registry.subscribe(atom, update);
      // Catch values emitted between the initial `registry.get()` and deferred `createSubscriber` mount.
      if (lastValue !== UNSET && !Object.is(registry.get(atom), lastValue)) {
        queueMicrotask(() => {
          if (alive) update();
        });
      }
      return () => {
        alive = false;
        unsub();
      };
    });
    entry = {
      track,
      setLast: (value: unknown) => {
        lastValue = value;
      },
    };
    readers.set(atom, entry);
  }
  entry.track();
  const value = registry.get(atom);
  entry.setLast(value);
  return value;
}
