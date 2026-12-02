// Cross-post parents: the other non-buffer threads an entry is filed into, apart from the thread
// it's currently shown under. Shared by CrossPosts display (Outline.svelte / Entry.svelte /
// NewRow.svelte), in-place writing (newrow.ts), and gf parent switching (goto.ts) so what's shown
// above a row, what Shift+Enter / Tab adopt, and where gf jumps can never drift.
import { titleOf, type Entry, type Id, type Model } from "$shared/model";
import { isRow, type Line, type Row } from "./outline";

export interface CrossPost {
  id: Id;
  title: string;
}

export interface CrossPostState {
  /** True whenever this row has cross-post parents and sits indented one level under a header. */
  indented: boolean;
  /** The header to render above this row (non-empty only on the first row of a contiguous run). */
  header: readonly CrossPost[];
  /** True if any row in this header's contiguous run (including an active NewRow) is selected. */
  headerSelected: boolean;
  /** Entry to focus when clicking a parent in the header (selected row in run, else first row). */
  jumpEntry?: Id;
}

export interface NewCrossPostSlot {
  at: string | null;
  above: boolean;
  depth: number;
  /** The thread it goes into (null if uncreated buffer or unfiled). */
  context: Id | null;
  /** Section/buffer namespace so rows in different sections or uncreated buffers never merge. */
  scope: string;
  extra: readonly Id[];
}

export interface CrossPostGroupInput {
  rows: readonly Line[];
  model: Model;
  depthOf: (row: Row) => number;
  hasBeforeBreak: (i: number) => boolean;
  hasDividerBreak: (i: number) => boolean;
  isSelected: (key: string) => boolean;
  newRow?: NewCrossPostSlot;
}

export interface CrossPostLayout {
  forRow: Map<string, CrossPostState>;
  forNew?: CrossPostState;
}

/** Other live, non-buffer threads `entry` is filed into besides `context`. */
export function otherParentsOf(model: Model, entry: Entry, context: Id | null): Entry[] {
  const out: Entry[] = [];
  for (const id of entry.filings.keys()) {
    // (An undone thread is deleted; a buffer is where it shows at Today, not a thread to name.)
    if (id === context || model.buffers.has(id)) continue;
    const parent = model.get(id);
    if (parent && parent.deleted !== true) out.push(parent);
  }
  return out;
}

/** Resolve explicit extra thread ids (e.g. from a NewRow's `#` choices) into displayable parents. */
function crossPostsFromIds(model: Model, ids: readonly Id[], context: Id | null): CrossPost[] {
  const seen = new Set<Id>();
  const out: CrossPost[] = [];
  for (const id of ids) {
    if (id === context || model.buffers.has(id) || seen.has(id)) continue;
    const parent = model.get(id);
    if (!parent || parent.deleted === true) continue;
    seen.add(id);
    out.push({ id, title: titleOf(parent) });
  }
  return out;
}

interface ActiveRun {
  sig: string;
  head: CrossPostState;
}

function runSignature(depth: number, scope: string, context: Id | null, parents: readonly CrossPost[]): string {
  const sorted = parents.map((p) => p.id).sort();
  return `${String(depth)}|${scope}|${context ?? ""}|${sorted.join(",")}`;
}

interface SlotItem {
  depth: number;
  scope: string;
  context: Id | null;
  parents: readonly CrossPost[];
  selected: boolean;
  entryId?: Id;
}

function advanceRun(active: ActiveRun | null, item: SlotItem): { state: CrossPostState; active: ActiveRun | null } {
  if (!item.parents.length) {
    return { state: { indented: false, header: [], headerSelected: false }, active: null };
  }
  const sig = runSignature(item.depth, item.scope, item.context, item.parents);
  if (active?.sig === sig) {
    if (item.selected) {
      active.head.headerSelected = true;
      if (item.entryId) active.head.jumpEntry = item.entryId;
    }
    return { state: { indented: true, header: [], headerSelected: false }, active };
  }
  const head: CrossPostState = {
    indented: true,
    header: item.parents,
    headerSelected: item.selected,
    ...(item.entryId ? { jumpEntry: item.entryId } : {}),
  };
  return { state: head, active: { sig, head } };
}

function rowParents(model: Model, row: Row): CrossPost[] {
  if (row.thread) return [];
  return otherParentsOf(model, row.entry, row.context).map((t) => ({ id: t.id, title: titleOf(t) }));
}

class RunWalker {
  readonly forRow = new Map<string, CrossPostState>();
  forNew: CrossPostState | undefined;
  private active: ActiveRun | null = null;
  private readonly input: CrossPostGroupInput;

  constructor(input: CrossPostGroupInput) {
    this.input = input;
  }

  private visitNew(): void {
    const nr = this.input.newRow;
    if (!nr) return;
    const parents = crossPostsFromIds(this.input.model, nr.extra, nr.context);
    const next = advanceRun(this.active, {
      depth: nr.depth,
      scope: nr.scope,
      context: nr.context,
      parents,
      selected: true,
    });
    this.forNew = next.state;
    this.active = next.active;
  }

  private visitNewAt(key: string, above: boolean): void {
    const nr = this.input.newRow;
    if (nr?.at === key && nr.above === above) this.visitNew();
  }

  private visitLine(line: Line, i: number): void {
    if (this.input.hasBeforeBreak(i)) this.active = null;
    this.visitNewAt(line.key, true);
    if (this.input.hasDividerBreak(i)) this.active = null;

    if (isRow(line)) {
      const next = advanceRun(this.active, {
        depth: this.input.depthOf(line),
        scope: line.section ?? "",
        context: line.context,
        parents: rowParents(this.input.model, line),
        selected: this.input.isSelected(line.key),
        entryId: line.entry.id,
      });
      this.forRow.set(line.key, next.state);
      this.active = next.active;
    } else {
      this.active = null;
    }

    this.visitNewAt(line.key, false);
  }

  run(): CrossPostLayout {
    this.input.rows.forEach((line, i) => this.visitLine(line, i));
    const nr = this.input.newRow;
    if (nr?.at === null && !nr.above) this.visitNew();
    return { forRow: this.forRow, ...(this.forNew ? { forNew: this.forNew } : {}) };
  }
}

/** Compute coalesced CrossPosts headers for the visible outline, including any active NewRow.
 *  Consecutive sibling rows with the same depth, context, and cross-post parent set share one
 *  header on the first row while keeping every row in the run indented one level beneath it. */
export function computeCrossPostLayout(input: CrossPostGroupInput): CrossPostLayout {
  return new RunWalker(input).run();
}
