// The tasks' row's window onto main (main/border.ts): what to show; the pointer over a bubble (so
// the row takes the mouse then, and lets it through otherwise); a bubble clicked; and a task's
// preview (its shots and windows), as the picker has.
import { contextBridge, ipcRenderer } from "electron";
import type { Span } from "../shared/attention";
import type { BoxPreview, NearShot, TaskStrip } from "../shared/ipc";

contextBridge.exposeInMainWorld("border", {
  /** What to show. */
  onShow: (cb: (strip: TaskStrip) => void) => {
    ipcRenderer.on("border:show", (_e, strip: TaskStrip) => {
      cb(strip);
    });
  },
  /** A task's replay to play (none: stop), its mark in the sidebar's log hovered. */
  onReplay: (cb: (near: NearShot[], color: string) => void) => {
    ipcRenderer.on("border:replay", (_e, near: NearShot[], color: string) => {
      cb(near, color);
    });
  },
  /** The Dock came up (true) or went: the row steps aside meanwhile. */
  onDock: (cb: (up: boolean) => void) => {
    ipcRenderer.on("border:dock", (_e, up: boolean) => {
      cb(up);
    });
  },
  /** Another window came to the front: flash the border. */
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
  /** "No task" clicked: the picker, as F16 opens it. */
  openPicker: () => {
    ipcRenderer.send("border:picker");
  },
  /** A bubble right-clicked: name its task. */
  name: (task: string, color: string) => {
    ipcRenderer.send("border:name", task, color);
  },
  preview: (spans: Span[]): Promise<BoxPreview> => ipcRenderer.invoke("box:preview", spans) as Promise<BoxPreview>,
});
