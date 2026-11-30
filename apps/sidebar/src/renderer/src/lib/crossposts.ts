// Cross-post parents: the other non-buffer threads an entry is filed into, apart from the thread
// it's currently shown under. Shared by CrossPosts display (Entry.svelte) and gf parent switching
// (goto.ts) so what's shown above a row and where gf jumps can never drift.
import type { Entry, Id, Model } from "$shared/model";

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
