// Is the Dock up over the sidebar's display? It hides itself until the pointer reaches the
// screen's bottom edge; while it's up, the tasks' row steps aside (border.ts), keeping its room.
// Its icons (native/dock.m, found off the main thread) are up when they reach above the display's
// bottom edge.
import type { Display } from "electron";
import type { NativeWM } from "./wm.js";

export function dockUp(native: NativeWM, display: () => Display): () => Promise<boolean> {
  let was: boolean | null = null;
  return async () => {
    const f = await native.dockFrame();
    const b = display().bounds;
    const up = !!f && f.y < b.y + b.height - 2 && f.x < b.x + b.width && f.x + f.w > b.x;
    if (up !== was)
      console.log(
        `[dock] ${up ? "up" : "down"}: ${f ? `${String(f.x)},${String(f.y)} ${String(f.w)}x${String(f.h)}` : "no icons found"}`,
      );
    was = up;
    return up;
  };
}
