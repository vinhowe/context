// The tasks' row's window onto main (main/border.ts): what to show; the pointer over a bubble (so
// the row takes the mouse then, and lets it through otherwise); a bubble clicked; and a task's
// preview (its shots and windows), as the picker has.
import { contextBridge, ipcRenderer } from "electron";
import type { Span } from "../shared/attention";
import type { BoxPreview, TaskStrip } from "../shared/ipc";

contextBridge.exposeInMainWorld("border", {
  onShow: (cb: (strip: TaskStrip) => void) => {
    ipcRenderer.on("border:show", (_e, strip: TaskStrip) => {
      cb(strip);
    });
  },
  hover: (over: boolean) => {
    ipcRenderer.send("border:hover", over);
  },
  pick: (task: string) => {
    ipcRenderer.send("border:pick", task);
  },
  preview: (spans: Span[]): Promise<BoxPreview> => ipcRenderer.invoke("box:preview", spans) as Promise<BoxPreview>,
});
