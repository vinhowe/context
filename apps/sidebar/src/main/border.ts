// The current task, always in view: a thin border in its color around the sidebar's display (the
// part windows use: below the menu bar, above the Dock; square-cornered) and its name at the bottom, over everything (every Space, fullscreen apps too) and clicked through.
// Nothing while no task is under way. The page says what the task is (pedals.ts there).
import { BrowserWindow, type Display } from "electron";
import type { TaskShown } from "$shared/ipc";

const PAGE = `<!doctype html><meta charset="utf-8"><style>
html,body{margin:0;height:100%;background:transparent;overflow:hidden}
#b{position:fixed;inset:0;border:3px solid transparent;box-sizing:border-box}
#n{position:fixed;left:50%;bottom:6px;transform:translateX(-50%);max-width:40vw;padding:2px 10px;
border-radius:999px;color:#fff;font:600 12px/18px -apple-system,system-ui,sans-serif;white-space:nowrap;
overflow:hidden;text-overflow:ellipsis;box-shadow:0 1px 4px rgb(0 0 0/.25)}
#n:empty{display:none}
</style><div id="b"></div><div id="n"></div><script>
function show(t){document.getElementById("b").style.borderColor=t.color;
const n=document.getElementById("n");n.textContent=t.name||"";n.style.background=t.color}
</script>`;

export class TaskBorder {
  private win: BrowserWindow | null = null;
  private shown: TaskShown | null = null;

  constructor(private readonly display: () => Display) {}

  show(task: TaskShown | null): void {
    this.shown = task;
    if (!task) {
      this.win?.hide();
      return;
    }
    const win = this.window();
    win.setBounds(this.display().workArea);
    void win.webContents.executeJavaScript(`show(${JSON.stringify(task)})`).catch(() => undefined);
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
