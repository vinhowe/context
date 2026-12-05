// Multi-attachment screenshot/video draft state controller for @context/dev-review.
import { mimeToAssetExt } from "@context/issues/core";
import { renderAnnotatedShot, type NormBox, type ShotMode } from "./shot-annotate.ts";
import type { ReviewImageInput } from "./transport.ts";

export interface PendingShot {
  readonly id: string;
  readonly image: ReviewImageInput;
  readonly boxes: readonly NormBox[];
  readonly mode: ShotMode;
}

export interface PendingShotsState {
  shots: readonly PendingShot[];
  activeId: string | null;
  replaceId: string | null;
}

let nextShotSeq = 1;
const allocateShotId = (): string => `shot-${String(nextShotSeq++)}`;

export const createPendingShotsState = (): PendingShotsState => ({ shots: [], activeId: null, replaceId: null });

/**
 * Reusable controller over a `PendingShotsState` backing object.
 * Pass a Svelte 5 `$state(createPendingShotsState())` proxy for reactive UI updates,
 * or omit it in Node unit tests for plain synchronous state.
 */
export class PendingShotsController {
  readonly #state: PendingShotsState;

  constructor(state: PendingShotsState = createPendingShotsState()) {
    this.#state = state;
  }

  get shots(): readonly PendingShot[] {
    return this.#state.shots;
  }

  get activeId(): string | null {
    return this.#state.activeId;
  }

  get replaceId(): string | null {
    return this.#state.replaceId;
  }

  get count(): number {
    return this.#state.shots.length;
  }

  get isReplacing(): boolean {
    return this.#state.replaceId !== null;
  }

  get activeShot(): PendingShot | null {
    const { shots, activeId } = this.#state;
    if (shots.length === 0) return null;
    return (activeId ? shots.find((s) => s.id === activeId) : undefined) ?? shots[0] ?? null;
  }

  append(image: ReviewImageInput, boxes: readonly NormBox[] = []): void {
    const cleanBoxes = [...boxes];
    const targetId = this.#state.replaceId;
    if (targetId && this.#state.shots.some((s) => s.id === targetId)) {
      this.#state.shots = this.#state.shots.map((s) =>
        s.id === targetId ? { ...s, image, boxes: cleanBoxes, mode: "highlight" as const } : s,
      );
      this.#state.activeId = targetId;
      this.#state.replaceId = null;
      return;
    }
    const created: PendingShot = { id: allocateShotId(), image, boxes: cleanBoxes, mode: "highlight" };
    this.#state.shots = [...this.#state.shots, created];
    this.#state.activeId = created.id;
    this.#state.replaceId = null;
  }

  appendMany(images: readonly ReviewImageInput[]): void {
    for (const img of images) this.append(img);
  }

  select(id: string): void {
    if (!this.#state.shots.some((s) => s.id === id)) return;
    this.#state.activeId = id;
    this.#state.replaceId = null;
  }

  #patch(
    id: string,
    patch: { readonly boxes?: readonly NormBox[]; readonly mode?: ShotMode; readonly image?: ReviewImageInput },
  ): void {
    this.#state.shots = this.#state.shots.map((s) =>
      s.id !== id
        ? s
        : {
            ...s,
            ...(patch.image ? { image: patch.image } : {}),
            ...(patch.boxes !== undefined ? { boxes: [...patch.boxes] } : {}),
            ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
          },
    );
  }

  setBoxes(id: string, boxes: readonly NormBox[]): void {
    this.#patch(id, { boxes });
  }

  setMode(id: string, mode: ShotMode): void {
    this.#patch(id, { mode });
  }

  replaceImage(id: string, image: ReviewImageInput): void {
    this.#patch(id, { image, boxes: [], mode: "highlight" });
  }

  remove(id: string): void {
    const idx = this.#state.shots.findIndex((s) => s.id === id);
    if (idx < 0) return;
    const shots = this.#state.shots.filter((s) => s.id !== id);
    this.#state.shots = shots;
    if (this.#state.activeId === id) this.#state.activeId = shots[idx]?.id ?? shots[idx - 1]?.id ?? null;
    if (this.#state.replaceId === id) this.#state.replaceId = null;
  }

  beginReplace(id: string): void {
    if (!this.#state.shots.some((s) => s.id === id)) return;
    this.#state.activeId = id;
    this.#state.replaceId = id;
  }

  cancelReplace(): void {
    this.#state.replaceId = null;
  }

  reset(): void {
    this.#state.shots = [];
    this.#state.activeId = null;
    this.#state.replaceId = null;
  }
}

/** Bake annotations for every pending image shot in order (videos pass through untouched). */
export async function bakePendingShots(
  shots: readonly PendingShot[],
  renderFn: typeof renderAnnotatedShot = renderAnnotatedShot,
): Promise<ReviewImageInput[]> {
  const out: ReviewImageInput[] = [];
  for (const shot of shots) out.push(await renderFn(shot.image, shot.boxes, shot.mode));
  return out;
}

/** Decode selected image File objects from a file input into ReviewImageInput entries. */
export async function readImageFiles(files: FileList | readonly File[]): Promise<ReviewImageInput[]> {
  const out: ReviewImageInput[] = [];
  for (const file of files) {
    if (!file.type.startsWith("image/")) continue;
    out.push({ bytes: new Uint8Array(await file.arrayBuffer()), ext: mimeToAssetExt(file.type) });
  }
  return out;
}
