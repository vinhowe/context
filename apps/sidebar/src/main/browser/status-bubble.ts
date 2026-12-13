// Click-through bottom-left hovered link preview pill rendered above live WebContentsView tabs.
import { BrowserWindow, type BaseWindow } from "electron";
import type { BrowserViewportLayout } from "../../shared/browser-ipc.js";

const BUBBLE_HEIGHT = 24;
const BUBBLE_INSET_X = 6;
const BUBBLE_INSET_Y = 6;
const BUBBLE_MAX_WIDTH = 520;
const BUBBLE_MIN_WIDTH = 96;

const BUBBLE_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
:root{color-scheme:light dark}
html,body{margin:0;padding:0;background:transparent;overflow:hidden;user-select:none;-webkit-user-select:none}
#pill{display:inline-block;max-width:100%;box-sizing:border-box;padding:3px 8px;border-radius:6px;
font:500 11px/16px -apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;
white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
background:rgba(248,248,248,.94);color:#262626;border:1px solid rgba(0,0,0,.12)}
@media(prefers-color-scheme:dark){#pill{background:rgba(24,24,24,.94);color:#d4d4d4;border-color:rgba(255,255,255,.14)}}
</style></head><body><div id="pill"></div></body></html>`;

const BUBBLE_DATA_URL = `data:text/html;charset=utf-8,${encodeURIComponent(BUBBLE_HTML)}`;

function estimateBubbleWidth(text: string, maxWidth: number): number {
  const est = Math.round(text.length * 6.5) + 22;
  return Math.max(BUBBLE_MIN_WIDTH, Math.min(maxWidth, est));
}

export class BrowserStatusBubble {
  private win: BrowserWindow | null = null;
  private host: BaseWindow | null = null;
  private ready = false;
  private currentUrl = "";
  private layout: BrowserViewportLayout | null = null;
  private overlayActive = false;

  attachHost(host: BaseWindow): void {
    if (this.host === host) return;
    this.destroyWindow();
    this.host = host;
  }

  detachHost(host: BaseWindow): void {
    if (this.host !== host) return;
    this.destroyWindow();
    this.host = null;
  }

  setLayout(layout: BrowserViewportLayout): void {
    this.layout = layout;
    if (!layout.visible || layout.pagesHidden || this.overlayActive) {
      this.hide();
      return;
    }
    if (this.currentUrl) this.render();
  }

  setOverlayActive(active: boolean): void {
    this.overlayActive = active;
    if (active) this.hide();
    else if (this.currentUrl) this.render();
  }

  setUrl(url: string): void {
    const clean = url.trim();
    if (clean === this.currentUrl) return;
    this.currentUrl = clean;
    if (!clean) {
      this.hide();
      return;
    }
    this.render();
  }

  hide(): void {
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) this.win.hide();
  }

  dispose(): void {
    this.destroyWindow();
    this.host = null;
    this.layout = null;
    this.currentUrl = "";
  }

  private ensureWindow(): BrowserWindow | null {
    if (this.win && !this.win.isDestroyed()) return this.win;
    if (!this.host || this.host.isDestroyed()) return null;
    const win = new BrowserWindow({
      parent: this.host,
      width: BUBBLE_MAX_WIDTH,
      height: BUBBLE_HEIGHT,
      frame: false,
      transparent: true,
      hasShadow: false,
      focusable: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    win.setIgnoreMouseEvents(true);
    this.ready = false;
    win.webContents.once("did-finish-load", () => {
      this.ready = true;
      if (this.currentUrl) this.render();
    });
    void win.loadURL(BUBBLE_DATA_URL).catch(() => undefined);
    this.win = win;
    return win;
  }

  private render(): void {
    if (
      !this.host ||
      this.host.isDestroyed() ||
      !this.layout?.visible ||
      this.layout.pagesHidden ||
      this.overlayActive
    ) {
      this.hide();
      return;
    }
    const win = this.ensureWindow();
    if (!win || !this.ready) return;
    const maxW = Math.min(BUBBLE_MAX_WIDTH, Math.max(BUBBLE_MIN_WIDTH, Math.round(this.layout.width - 16)));
    const width = estimateBubbleWidth(this.currentUrl, maxW);
    const content = this.host.getContentBounds();
    const x = Math.round(content.x + this.layout.x + BUBBLE_INSET_X);
    const y = Math.round(content.y + this.layout.y + this.layout.height - BUBBLE_HEIGHT - BUBBLE_INSET_Y);
    win.setBounds({ x, y, width, height: BUBBLE_HEIGHT });
    void win.webContents
      .executeJavaScript(`document.getElementById("pill").textContent = ${JSON.stringify(this.currentUrl)};`, false)
      .catch(() => undefined);
    if (!win.isVisible()) win.showInactive();
  }

  private destroyWindow(): void {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
    this.ready = false;
  }
}
