// The tasks' row's window onto main (main/border.ts): what to show; the pointer over a bubble (so
// the row takes the mouse then, and lets it through otherwise); a bubble clicked; and a task's
// preview (its shots and windows), as the picker has.
import { contextBridge, ipcRenderer } from "electron";
import type { Span } from "../shared/attention";
import type { BoxPreview, TaskStrip } from "../shared/ipc";

contextBridge.exposeInMainWorld("border", {
  /** What to show, and where the display's top left is from the window's (shots are placed by
   *  the display). */
  onShow: (cb: (strip: TaskStrip, origin: { x: number; y: number }) => void) => {
    ipcRenderer.on("border:show", (_e, strip: TaskStrip, origin: { x: number; y: number }) => {
      cb(strip, origin);
    });
  },
  /** Another window came to the front: glow the border softly. */
  onFlash: (cb: () => void) => {
    ipcRenderer.on("border:flash", () => {
      cb();
    });
  },
  hover: (over: boolean) => {
    ipcRenderer.send("border:hover", over);
  },
  pick: (task: string) => {
    ipcRenderer.send("border:pick", task);
  },
  /** A bubble right-clicked: name its task. */
  name: (task: string, color: string) => {
    ipcRenderer.send("border:name", task, color);
  },
  preview: (spans: Span[]): Promise<BoxPreview> => ipcRenderer.invoke("box:preview", spans) as Promise<BoxPreview>,
});
