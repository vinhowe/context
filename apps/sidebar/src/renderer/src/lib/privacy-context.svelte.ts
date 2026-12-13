// Shared reactive privacy unlock context: when a private task is active in ContextWindowApp,
// its linked private thread roots are unlocked so the Outliner, backlinks, and `[[ref]]` chips
// show their real names everywhere while that task is active, then snap back to `Thread N` on exit.
import { untrack } from "svelte";
import type { Id, Model } from "$shared/model";

class PrivacyContext {
  /** Private root thread ids unlocked by the currently active Context task (empty when inactive). */
  unlockedRoots = $state<readonly Id[]>([]);

  setUnlockedRoots(roots: readonly Id[]): void {
    const prev = untrack(() => this.unlockedRoots);
    if (roots.length === prev.length && roots.every((id, i) => id === prev[i])) {
      return;
    }
    this.unlockedRoots = [...roots];
  }

  /** Entries still masked from view: all private entries minus those unlocked by the active task. */
  hiddenScope(model: Model): ReadonlySet<Id> {
    const all = model.privacy.scope(model);
    if (all.size === 0 || this.unlockedRoots.length === 0) return all;
    const unlocked = model.privacy.scopeOf(model, this.unlockedRoots);
    if (unlocked.size === 0) return all;
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- ephemeral computed ReadonlySet
    const out = new Set<Id>();
    for (const id of all) {
      if (!unlocked.has(id)) out.add(id);
    }
    return out;
  }
}

export const privacyContext = new PrivacyContext();
