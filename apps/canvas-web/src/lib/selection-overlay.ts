import type { SelectionOverlayView } from "#lib/wasm/types";

export interface RotateStemLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Compute the top-center stem connecting the selection top edge (midpoint of `nw` and `ne`) to the rotate knob. */
export function computeRotateStem(
  handles: SelectionOverlayView["handles"],
  rotateHandle: SelectionOverlayView["rotate_handle"],
): RotateStemLine | null {
  if (!rotateHandle) return null;
  const nw = handles.find((h) => h.kind === "nw");
  const ne = handles.find((h) => h.kind === "ne");
  if (!nw || !ne) return null;
  return {
    x1: (nw.x + ne.x) * 0.5,
    y1: (nw.y + ne.y) * 0.5,
    x2: rotateHandle.x,
    y2: rotateHandle.y,
  };
}
