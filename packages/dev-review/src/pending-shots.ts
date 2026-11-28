// Pure immutable state helpers for multi-attachment screenshot/video drafts in @context/dev-review.
import { renderAnnotatedShot, type NormBox, type ShotMode } from "./shot-annotate.ts";
import type { ReviewImageInput } from "./transport.ts";

export interface PendingShot {
  readonly id: string;
  readonly image: ReviewImageInput;
  readonly boxes: readonly NormBox[];
  readonly mode: ShotMode;
}

export interface PendingShotsState {
  readonly shots: readonly PendingShot[];
  readonly activeId: string | null;
  readonly replaceId: string | null;
}

let nextShotSeq = 1;

function allocateShotId(): string {
  const id = `shot-${String(nextShotSeq)}`;
  nextShotSeq += 1;
  return id;
}

export function createPendingShotsState(): PendingShotsState {
  return { shots: [], activeId: null, replaceId: null };
}

export function activePendingShot(state: PendingShotsState): PendingShot | null {
  if (state.shots.length === 0) return null;
  if (state.activeId) {
    const found = state.shots.find((s) => s.id === state.activeId);
    if (found) return found;
  }
  return state.shots[0] ?? null;
}

export function appendPendingShot(
  state: PendingShotsState,
  image: ReviewImageInput,
  boxes: readonly NormBox[] = [],
): PendingShotsState {
  const cleanBoxes = [...boxes];
  if (state.replaceId && state.shots.some((s) => s.id === state.replaceId)) {
    const targetId = state.replaceId;
    const shots = state.shots.map((s) =>
      s.id === targetId ? { ...s, image, boxes: cleanBoxes, mode: "highlight" as const } : s,
    );
    return { shots, activeId: targetId, replaceId: null };
  }
  const created: PendingShot = {
    id: allocateShotId(),
    image,
    boxes: cleanBoxes,
    mode: "highlight",
  };
  return { shots: [...state.shots, created], activeId: created.id, replaceId: null };
}

export function appendPendingShots(state: PendingShotsState, images: readonly ReviewImageInput[]): PendingShotsState {
  let next = state;
  for (const img of images) next = appendPendingShot(next, img);
  return next;
}

export function selectPendingShot(state: PendingShotsState, id: string): PendingShotsState {
  if (!state.shots.some((s) => s.id === id)) return state;
  return { ...state, activeId: id, replaceId: null };
}

export function updatePendingShot(
  state: PendingShotsState,
  id: string,
  patch: { readonly boxes?: readonly NormBox[]; readonly mode?: ShotMode; readonly image?: ReviewImageInput },
): PendingShotsState {
  const shots = state.shots.map((s) => {
    if (s.id !== id) return s;
    return {
      ...s,
      ...(patch.image ? { image: patch.image } : {}),
      ...(patch.boxes !== undefined ? { boxes: [...patch.boxes] } : {}),
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
    };
  });
  return { ...state, shots };
}

export function removePendingShot(state: PendingShotsState, id: string): PendingShotsState {
  const idx = state.shots.findIndex((s) => s.id === id);
  if (idx < 0) return state;
  const shots = state.shots.filter((s) => s.id !== id);
  let activeId = state.activeId;
  if (activeId === id) {
    activeId = shots[idx]?.id ?? shots[idx - 1]?.id ?? null;
  }
  const replaceId = state.replaceId === id ? null : state.replaceId;
  return { shots, activeId, replaceId };
}

export function beginReplaceShot(state: PendingShotsState, id: string): PendingShotsState {
  if (!state.shots.some((s) => s.id === id)) return state;
  return { ...state, activeId: id, replaceId: id };
}

export function cancelReplaceShot(state: PendingShotsState): PendingShotsState {
  return state.replaceId === null ? state : { ...state, replaceId: null };
}

/** Bake annotations for every pending image shot in order (videos pass through untouched). */
export async function bakePendingShots(
  shots: readonly PendingShot[],
  renderFn: typeof renderAnnotatedShot = renderAnnotatedShot,
): Promise<ReviewImageInput[]> {
  const out: ReviewImageInput[] = [];
  for (const shot of shots) {
    out.push(await renderFn(shot.image, shot.boxes, shot.mode));
  }
  return out;
}

/** Decode selected image File objects from a file input into ReviewImageInput entries. */
export async function readImageFiles(files: FileList | readonly File[]): Promise<ReviewImageInput[]> {
  const out: ReviewImageInput[] = [];
  for (const file of files) {
    if (!file.type.startsWith("image/")) continue;
    const rawExt = file.type.slice("image/".length).toLowerCase().replace("jpeg", "jpg").replace("svg+xml", "svg");
    const ext = /^[a-z0-9]{1,8}$/.test(rawExt) ? rawExt : "png";
    out.push({ bytes: new Uint8Array(await file.arrayBuffer()), ext });
  }
  return out;
}
