// The pedal box's window onto main (main/box.ts): what to show, and what was chosen.
import { contextBridge, ipcRenderer } from "electron";
import type { BoxShow } from "../shared/ipc";

contextBridge.exposeInMainWorld("box", {
  onShow: (cb: (show: BoxShow) => void) => {
    ipcRenderer.on("box:show", (_e, show: BoxShow) => {
      cb(show);
    });
  },
  /** What was typed or picked (null: nothing; the box closes either way). */
  answer: (value: string | null) => {
    ipcRenderer.send("box:answer", value);
  },
});
