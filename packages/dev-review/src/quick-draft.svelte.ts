// Persistent reactive draft state for DevQuickIssueForm + reactive PendingShotsController factory.
import { createPendingShotsState, PendingShotsController } from "./pending-shots.ts";

/** Create a Svelte 5 reactive `PendingShotsController` backed by `$state`. */
export function createReactiveShots(): PendingShotsController {
  const state = $state(createPendingShotsState());
  return new PendingShotsController(state);
}

class QuickDraftStore extends PendingShotsController {
  note = $state("");
  later = $state(false);
  reopenOnCancel = $state(false);

  constructor() {
    const state = $state(createPendingShotsState());
    super(state);
  }

  override reset(): void {
    this.note = "";
    this.later = false;
    this.reopenOnCancel = false;
    super.reset();
  }
}

export const quickDraft = new QuickDraftStore();
