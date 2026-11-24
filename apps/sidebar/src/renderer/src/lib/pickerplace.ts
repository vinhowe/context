// Where an inline picker (# and [[: MentionPicker, LinkPicker) opens: under the line being
// written, where the eye is, unless there isn't room for it there (near the window's foot), then
// over it; over it always for the entry box (`up`), which sits at the foot.

/** An action: the picker's side, decided as it opens. */
export function place(node: HTMLElement, up?: boolean): void {
  const anchor = node.parentElement?.getBoundingClientRect();
  const over = up === true || !anchor || anchor.bottom + node.offsetHeight + 8 > window.innerHeight;
  node.classList.add(...(over ? ["bottom-full", "mb-1"] : ["top-full", "mt-1"]));
}
