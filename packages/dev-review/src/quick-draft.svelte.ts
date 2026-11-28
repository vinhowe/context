// Persistent reactive draft state for DevQuickIssueForm so typed text and existing shots
// survive drawer close/reopen during additional region or video captures.
import {
  activePendingShot,
  appendPendingShot,
  appendPendingShots,
  beginReplaceShot,
  cancelReplaceShot,
  createPendingShotsState,
  removePendingShot,
  selectPendingShot,
  updatePendingShot,
  type PendingShot,
  type PendingShotsState,
} from "./pending-shots.ts";
import type { NormBox, ShotMode } from "./shot-annotate.ts";
import type { ReviewImageInput } from "./transport.ts";

class QuickDraftStore {
  note = $state("");
  later = $state(false);
  shotsState = $state<PendingShotsState>(createPendingShotsState());
  reopenOnCancel = $state(false);

  get shots(): readonly PendingShot[] {
    return this.shotsState.shots;
  }

  get activeShot(): PendingShot | null {
    return activePendingShot(this.shotsState);
  }

  get count(): number {
    return this.shotsState.shots.length;
  }

  get isReplacing(): boolean {
    return this.shotsState.replaceId !== null;
  }

  append(image: ReviewImageInput, boxes: readonly NormBox[] = []): void {
    this.shotsState = appendPendingShot(this.shotsState, image, boxes);
  }

  appendMany(images: readonly ReviewImageInput[]): void {
    this.shotsState = appendPendingShots(this.shotsState, images);
  }

  select(id: string): void {
    this.shotsState = selectPendingShot(this.shotsState, id);
  }

  setBoxes(id: string, boxes: readonly NormBox[]): void {
    this.shotsState = updatePendingShot(this.shotsState, id, { boxes });
  }

  setMode(id: string, mode: ShotMode): void {
    this.shotsState = updatePendingShot(this.shotsState, id, { mode });
  }

  replaceImage(id: string, image: ReviewImageInput): void {
    this.shotsState = updatePendingShot(this.shotsState, id, { image, boxes: [], mode: "highlight" });
  }

  remove(id: string): void {
    this.shotsState = removePendingShot(this.shotsState, id);
  }

  beginReplace(id: string): void {
    this.shotsState = beginReplaceShot(this.shotsState, id);
  }

  cancelReplace(): void {
    this.shotsState = cancelReplaceShot(this.shotsState);
  }

  reset(): void {
    this.note = "";
    this.later = false;
    this.shotsState = createPendingShotsState();
    this.reopenOnCancel = false;
  }
}

export const quickDraft = new QuickDraftStore();
