// The pedal box's window onto main (main/box.ts): what to show, and what was chosen.
import { contextBridge, ipcRenderer } from "electron";
import type { Span } from "../shared/attention";
import type { BoxPreview, BoxShow } from "../shared/ipc";

contextBridge.exposeInMainWorld("box", {
  onShow: (cb: (show: BoxShow) => void) => {
    ipcRenderer.on("box:show", (_e, show: BoxShow) => {
      cb(show);
    });
  },
  /** A task's preview: its shots and windows over its stretches. */
  preview: (spans: Span[]): Promise<BoxPreview> => ipcRenderer.invoke("box:preview", spans) as Promise<BoxPreview>,
  /** What was typed or picked (null: nothing; the box closes either way). */
  answer: (value: string | null) => {
    ipcRenderer.send("box:answer", value);
  },
});
