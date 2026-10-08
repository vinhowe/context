// The pedal box's window onto main (main/box.ts): what to show, and what was chosen.
import { contextBridge, ipcRenderer } from "electron";
import type { Span } from "../shared/attention";
import type { BoxPreview, BoxShow } from "../shared/ipc";

contextBridge.exposeInMainWorld("box", {
  /** What to show. */
  onShow: (cb: (show: BoxShow) => void) => {
    ipcRenderer.on("box:show", (_e, show: BoxShow) => {
      cb(show);
    });
  },
  /** A task's preview: its shots and windows over its stretches. */
  preview: (spans: Span[]): Promise<BoxPreview> => ipcRenderer.invoke("box:preview", spans) as Promise<BoxPreview>,
  /** A new task, named as typed (the picker found nothing called that, or it was chosen). */
  create: (text: string) => {
    ipcRenderer.send("box:create", text);
  },
  /** The name typed (null: none; the box closes either way). */
  answer: (text: string | null) => {
    ipcRenderer.send("box:answer", text);
  },
  /** A task chosen to go back to (the box closes). */
  pick: (task: string) => {
    ipcRenderer.send("box:pick", task);
  },
  /** A task dropped from the list (the box stays). */
  drop: (task: string) => {
    ipcRenderer.send("box:drop", task);
  },
});
