// The tasks, always in view: a thin border in the current task's color around the sidebar's
// display (the part windows use: below the menu bar, above the Dock; square-cornered), and along
// the bottom a row of bubbles, the last few tasks dimmer on the left, the current one last. Over
// everything (every Space, fullscreen apps too) and clicked through. Nothing with no tasks. The
// page says what they are and what they're called (taskwords.ts there).
import { BrowserWindow, type Display } from "electron";
import type { TaskStrip } from "$shared/ipc";

const PAGE = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
#b{position:fixed;inset:0;border:3px solid transparent;box-sizing:border-box}
#row{position:fixed;left:0;right:0;bottom:6px;display:flex;justify-content:center;gap:6px;padding:0 12px}
.t{max-width:220px;padding:2px 10px;border-radius:999px;color:#fff;white-space:nowrap;overflow:hidden;
text-overflow:ellipsis;font:500 11px/17px -apple-system,system-ui,sans-serif;box-shadow:0 1px 4px rgb(0 0 0/.25);opacity:.6}
.t.now{opacity:1;font-weight:700;font-size:12px;line-height:18px;max-width:320px}
</style><div id="b"></div><div id="row"></div><script>
function show(s){document.getElementById("b").style.borderColor=s.current?s.current.color:"transparent";
const row=document.getElementById("row");row.textContent="";
for(const t of [...s.recent,...(s.current?[{...s.current,now:true}]:[])]){
const el=document.createElement("div");el.className="t"+(t.now?" now":"");el.textContent=t.label;
el.style.background=t.color;row.append(el)}}
</script>`;

export class TaskBorder {
  private win: BrowserWindow | null = null;
  private shown: TaskStrip | null = null;

  constructor(private readonly display: () => Display) {}

  show(strip: TaskStrip | null): void {
    this.shown = strip;
    if (!strip) {
      this.win?.hide();
      return;
    }
    const win = this.window();
    win.setBounds(this.display().workArea);
    void win.webContents.executeJavaScript(`show(${JSON.stringify(strip)})`).catch(() => undefined);
    win.showInactive();
  }

  /** The display changed: cover it again. */
  relayout(): void {
    this.show(this.shown);
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const win = new BrowserWindow({
      ...this.display().workArea,
      show: false,
      frame: false,
      transparent: true,
      roundedCorners: false,
      focusable: false,
      hasShadow: false,
      resizable: false,
      movable: false,
      skipTaskbar: true,
      hiddenInMissionControl: true,
      ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
      webPreferences: { sandbox: true, backgroundThrottling: false },
    });
    win.setIgnoreMouseEvents(true);
    win.setAlwaysOnTop(true, "screen-saver");
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    void win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
    this.win = win;
    return win;
  }
}
