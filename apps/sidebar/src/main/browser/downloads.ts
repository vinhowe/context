import { existsSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { app, shell, type DownloadItem, type Session } from "electron";
import type { BrowserDownloadAction, BrowserDownloadStatus, BrowserDownloadSummary } from "../../shared/browser-ipc.js";

const PROGRESS_THROTTLE_MS = 150;
const SAVE_AS_TTL_MS = 30_000;

interface MutableDownload {
  id: string;
  filename: string;
  url: string;
  savePath: string;
  receivedBytes: number;
  totalBytes: number;
  status: BrowserDownloadStatus;
}

interface TrackedDownload {
  id: string;
  item: DownloadItem | null;
  summary: MutableDownload;
}

function uniquePath(dir: string, filename: string): string {
  const safe = basename(filename) || "download";
  const ext = extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;
  let candidate = join(dir, safe);
  for (let i = 1; existsSync(candidate); i++) {
    candidate = join(dir, `${stem} (${i})${ext}`);
  }
  return candidate;
}

function statusOf(item: DownloadItem): BrowserDownloadStatus {
  if (item.isPaused()) return "paused";
  const state = item.getState();
  if (state === "completed" || state === "cancelled" || state === "interrupted") return state;
  return "progressing";
}

export class BrowserDownloadManager {
  private readonly items = new Map<string, TrackedDownload>();
  private readonly pendingSaveAs = new Map<string, number>();
  private readonly attachedSessions = new WeakSet<Session>();
  private seq = 0;
  private throttleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    browserSession: Session,
    private readonly onChange: () => void,
    private readonly onStarted: () => void,
  ) {
    this.attachSession(browserSession);
  }

  /** Attach download tracking to a session partition (idempotent per Session). */
  attachSession(sess: Session): void {
    if (this.attachedSessions.has(sess)) return;
    this.attachedSessions.add(sess);
    sess.on("will-download", (_event, item) => this.track(item));
  }

  /** Mark the next download for `url` to prompt with a native Save As dialog instead of auto-saving. */
  requestSaveAs(url: string): void {
    this.pendingSaveAs.set(url, Date.now() + SAVE_AS_TTL_MS);
  }

  registerSynthetic(filename: string, savePath: string, bytes: number): void {
    const id = `dl-${++this.seq}`;
    this.items.set(id, {
      id,
      item: null,
      summary: {
        id,
        filename,
        url: "about:pdf",
        savePath,
        receivedBytes: bytes,
        totalBytes: bytes,
        status: "completed",
      },
    });
    this.onStarted();
    this.emitNow();
  }

  list(): BrowserDownloadSummary[] {
    return [...this.items.values()].map((d) => ({ ...d.summary })).reverse();
  }

  act(id: string, action: BrowserDownloadAction): void {
    const entry = this.items.get(id);
    if (!entry) return;
    if (action === "open" || action === "reveal") {
      this.openEntry(entry, action);
      return;
    }
    const item = entry.item;
    if (!item) return;
    if (action === "pause" && !item.isPaused()) item.pause();
    else if (action === "resume" && item.canResume()) item.resume();
    else if (action === "cancel") item.cancel();
    this.sync(entry, true);
  }

  clearFinished(): void {
    for (const [id, entry] of this.items) {
      if (entry.summary.status !== "progressing" && entry.summary.status !== "paused") {
        this.items.delete(id);
      }
    }
    this.emitNow();
  }

  dispose(): void {
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
  }

  private openEntry(entry: TrackedDownload, action: "open" | "reveal"): void {
    if (!entry.summary.savePath) return;
    if (action === "open") void shell.openPath(entry.summary.savePath);
    else shell.showItemInFolder(entry.summary.savePath);
  }

  private consumeSaveAs(item: DownloadItem): boolean {
    const now = Date.now();
    for (const [url, exp] of this.pendingSaveAs) {
      if (exp < now) this.pendingSaveAs.delete(url);
    }
    const candidates = [item.getURL(), ...item.getURLChain()];
    for (const url of candidates) {
      if (this.pendingSaveAs.delete(url)) return true;
    }
    return false;
  }

  private track(item: DownloadItem): void {
    const id = `dl-${++this.seq}`;
    const defaultPath = uniquePath(app.getPath("downloads"), item.getFilename());
    const askWhere = this.consumeSaveAs(item);
    if (askWhere) item.setSaveDialogOptions({ defaultPath });
    else item.setSavePath(defaultPath);
    const entry: TrackedDownload = {
      id,
      item,
      summary: {
        id,
        filename: basename(defaultPath),
        url: item.getURL(),
        savePath: askWhere ? "" : defaultPath,
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
        status: "progressing",
      },
    };
    this.items.set(id, entry);
    item.on("updated", () => this.sync(entry, false));
    item.once("done", (_e, state) => {
      const chosenPath = item.getSavePath();
      if (chosenPath) {
        entry.summary.savePath = chosenPath;
        entry.summary.filename = basename(chosenPath);
      }
      entry.summary.receivedBytes = item.getReceivedBytes();
      entry.summary.totalBytes = item.getTotalBytes();
      entry.summary.status = state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "interrupted";
      entry.item = null;
      this.emitNow();
    });
    this.onStarted();
    this.emitNow();
  }

  private sync(entry: TrackedDownload, immediate: boolean): void {
    if (!entry.item) return;
    const chosenPath = entry.item.getSavePath();
    if (chosenPath) {
      entry.summary.savePath = chosenPath;
      entry.summary.filename = basename(chosenPath);
    }
    entry.summary.receivedBytes = entry.item.getReceivedBytes();
    entry.summary.totalBytes = entry.item.getTotalBytes();
    entry.summary.status = statusOf(entry.item);
    if (immediate) this.emitNow();
    else this.emitThrottled();
  }

  private emitThrottled(): void {
    if (this.throttleTimer) return;
    this.throttleTimer = setTimeout(() => {
      this.throttleTimer = null;
      this.onChange();
    }, PROGRESS_THROTTLE_MS);
    this.throttleTimer.unref();
  }

  private emitNow(): void {
    if (this.throttleTimer) {
      clearTimeout(this.throttleTimer);
      this.throttleTimer = null;
    }
    this.onChange();
  }
}
