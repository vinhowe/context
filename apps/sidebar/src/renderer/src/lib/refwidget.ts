// References to entries while editing ($shared/refs.ts): each `[[ID]]` of an entry is drawn as its
// chip (refchips.ts) on every line, the cursor's too, since what's written there is only an id. The
// cursor steps over a chip as one thing, h and l included (vim moves by its own reckoning, so a
// cursor landing inside one is moved to its edge, on the side it was going). gd on a chip goes to
// its entry (editor.ts). A reference to no entry stays as written.
import { EditorSelection, EditorState, StateField, type Extension, type RangeSet } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { refsIn } from "$shared/refs";
import { chipClass, populateRefChipDom, refLook, type RefLook } from "./refchips";
import { store } from "./store.svelte";
import { view } from "./view.svelte";

class Chip extends WidgetType {
  constructor(
    readonly entry: string,
    readonly look: RefLook,
  ) {
    super();
  }
  override eq(other: Chip): boolean {
    const [a, b] = [other.look, this.look];
    return (
      other.entry === this.entry &&
      a.title === b.title &&
      a.leaf === b.leaf &&
      a.trail.length === b.trail.length &&
      a.done === b.done &&
      a.named === b.named &&
      a.private === b.private
    );
  }
  override toDOM(): HTMLElement {
    const el = document.createElement("span");
    el.className = chipClass(this.look);
    el.dataset.ref = this.entry;
    populateRefChipDom(el, this.look);
    return el;
  }
}

function build(state: EditorState): DecorationSet {
  const chips = refsIn(state.doc.toString()).flatMap((r) => {
    const look = refLook(store.model, r.entry, view.current?.id, view.hidden);
    return look ? [Decoration.replace({ widget: new Chip(r.entry, look) }).range(r.from, r.to)] : [];
  });
  return Decoration.set(chips);
}

const chips = StateField.define<DecorationSet>({
  create: build,
  update: (deco, tr) => (tr.docChanged ? build(tr.state) : deco),
  provide: (f) => [EditorView.decorations.from(f), EditorView.atomicRanges.of((v) => v.state.field(f))],
});

/** The chip `pos` is strictly inside, if any. */
function inside(set: RangeSet<Decoration>, pos: number): { from: number; to: number } | undefined {
  let hit: { from: number; to: number } | undefined;
  set.between(pos, pos, (from, to) => {
    if (from < pos && pos < to) hit = { from, to };
  });
  return hit;
}

/** A cursor moved inside a chip goes to its edge: the far one, the way it was going. */
const stepOver = EditorState.transactionFilter.of((tr) => {
  if (!tr.selection || tr.docChanged) return tr;
  const set = tr.startState.field(chips);
  const was = tr.startState.selection.main.head;
  const sel = tr.selection;
  const ranges = sel.ranges.map((r) => {
    const hit = inside(set, r.head);
    if (!hit) return r;
    const head = r.head > was ? hit.to : hit.from;
    return r.empty ? EditorSelection.cursor(head) : EditorSelection.range(r.anchor, head);
  });
  if (ranges.every((r, i) => r === sel.ranges[i])) return tr;
  return [tr, { selection: EditorSelection.create(ranges, sel.mainIndex), sequential: true }];
});

/** The entry of the chip at `pos` (on it, or the cursor at its start). */
export function refAt(state: EditorState, pos: number): string | undefined {
  const line = state.doc.lineAt(pos);
  const at = pos - line.from;
  return refsIn(line.text).find(
    (r) => r.from <= at && at < r.to && refLook(store.model, r.entry, undefined, view.hidden),
  )?.entry;
}

export const refChips: Extension = [chips, stepOver];
