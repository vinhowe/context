// Renderer-side atomic thread merge wrapper around $shared/merge.
import { canMergeThread, mergeThreadDrafts } from "$shared/merge";
import { titleOf, type Id } from "$shared/model";
import { copyPlain } from "./copy";
import { perform } from "./history";
import { store } from "./store.svelte";
import { flash } from "./ui.svelte";
import { switchTo, view } from "./view.svelte";

export { canMergeThread };

/** Merge `sourceId` into `targetId` in one atomic undo, navigating to `targetId` if viewing `sourceId`. */
export async function mergeThreadInto(sourceId: Id, targetId: Id): Promise<boolean> {
  const source = store.model.get(sourceId);
  const target = store.model.get(targetId);
  const drafts = mergeThreadDrafts(store.model, sourceId, targetId);
  if (!source || !target || !drafts.length) return false;
  const fromTitle = titleOf(source);
  const toTitle = titleOf(target);
  if (view.current?.id === sourceId) switchTo(targetId);
  await perform(`merge “${fromTitle}” into “${toTitle}”`, drafts);
  flash(copyPlain("sidebar.thread.merged", { from: fromTitle, to: toTitle }), { toast: true, undo: true });
  return true;
}
