import { existsSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { app, shell, type DownloadItem, type Session } from "electron";
import type { BrowserDownloadAction, BrowserDownloadStatus, BrowserDownloadSummary } from "../../shared/browser-ipc.js";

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
  private seq = 0;

  constructor(
    browserSession: Session,
    private readonly onChange: () => void,
    private readonly onStarted: () => void,
  ) {
    browserSession.on("will-download", (_event, item) => this.track(item));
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
    this.onChange();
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
    this.sync(entry);
  }

  clearFinished(): void {
    for (const [id, entry] of this.items) {
      if (entry.summary.status !== "progressing" && entry.summary.status !== "paused") {
        this.items.delete(id);
      }
    }
    this.onChange();
  }

  private openEntry(entry: TrackedDownload, action: "open" | "reveal"): void {
    if (!entry.summary.savePath) return;
    if (action === "open") void shell.openPath(entry.summary.savePath);
    else shell.showItemInFolder(entry.summary.savePath);
  }

  private track(item: DownloadItem): void {
    const id = `dl-${++this.seq}`;
    const savePath = uniquePath(app.getPath("downloads"), item.getFilename());
    item.setSavePath(savePath);
    const entry: TrackedDownload = {
      id,
      item,
      summary: {
        id,
        filename: basename(savePath),
        url: item.getURL(),
        savePath,
        receivedBytes: item.getReceivedBytes(),
        totalBytes: item.getTotalBytes(),
        status: "progressing",
      },
    };
    this.items.set(id, entry);
    item.on("updated", () => this.sync(entry));
    item.once("done", (_e, state) => {
      entry.summary.receivedBytes = item.getReceivedBytes();
      entry.summary.totalBytes = item.getTotalBytes();
      entry.summary.status = state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "interrupted";
      entry.item = null;
      this.onChange();
    });
    this.onStarted();
    this.onChange();
  }

  private sync(entry: TrackedDownload): void {
    if (!entry.item) return;
    entry.summary.receivedBytes = entry.item.getReceivedBytes();
    entry.summary.totalBytes = entry.item.getTotalBytes();
    entry.summary.status = statusOf(entry.item);
    this.onChange();
  }
}
