// The pedal box's window onto main (main/box.ts): what to show, and what was chosen.
import { contextBridge, ipcRenderer } from "electron";
import type { Span } from "../shared/attention";
import type { BoxPreview, BoxShow } from "../shared/ipc";

contextBridge.exposeInMainWorld("box", {
  /** What to show, and where the display's top left is from the window's (shots are placed by
   *  the display). */
  onShow: (cb: (show: BoxShow, origin: { x: number; y: number }) => void) => {
    ipcRenderer.on("box:show", (_e, show: BoxShow, origin: { x: number; y: number }) => {
      cb(show, origin);
    });
  },
  /** A task's preview: its shots and windows over its stretches. */
  preview: (spans: Span[]): Promise<BoxPreview> => ipcRenderer.invoke("box:preview", spans) as Promise<BoxPreview>,
  /** A new task, named as typed (the picker found nothing called that, or it was chosen). */
  create: (text: string) => {
    ipcRenderer.send("box:create", text);
  },
  /** What was typed or picked (null: nothing; the box closes either way). */
  answer: (value: string | null) => {
    ipcRenderer.send("box:answer", value);
  },
});
