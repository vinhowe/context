// One ResizeObserver for every element that wants to know its size. Its callbacks run after
// layout, all together, before the frame is painted: measuring there costs no extra layout,
// where measuring each row as it mounts forces one per row.

const callbacks = new Map<Element, () => void>();
let observer: ResizeObserver | undefined;

function shared(): ResizeObserver {
  observer ??= new ResizeObserver((entries) => {
    for (const e of entries) callbacks.get(e.target)?.();
  });
  return observer;
}

/** Call `measure` once laid out, and whenever `el` changes size; the returned function stops. */
export function onResize(el: Element, measure: () => void): () => void {
  callbacks.set(el, measure);
  shared().observe(el);
  return () => {
    callbacks.delete(el);
    shared().unobserve(el);
  };
}
