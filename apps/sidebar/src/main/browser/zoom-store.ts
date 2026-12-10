// Per-host persisted browser zoom levels stored in `browser-zoom.json`.
import { join } from "node:path";
import { readJson, writeJson } from "../files.js";

const ZOOM_FILE = "browser-zoom.json";
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 3;

export function zoomHostOf(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function clampZoom(factor: number): number {
  return Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, factor)) * 100) / 100;
}

export class BrowserZoomStore {
  private readonly levels = new Map<string, number>();
  private readonly file: string;

  constructor(userDataDir: string) {
    this.file = join(userDataDir, ZOOM_FILE);
    this.load();
  }

  getForUrl(url: string): number {
    const host = zoomHostOf(url);
    return host ? (this.levels.get(host) ?? 1) : 1;
  }

  setForUrl(url: string, factor: number): string | null {
    const host = zoomHostOf(url);
    if (!host || !Number.isFinite(factor)) return null;
    const clamped = clampZoom(factor);
    if (Math.abs(clamped - 1) < 0.005) this.levels.delete(host);
    else this.levels.set(host, clamped);
    this.save();
    return host;
  }

  applyToWebContents(wc: Electron.WebContents, url: string): boolean {
    if (wc.isDestroyed()) return false;
    const wanted = this.getForUrl(url);
    if (Math.abs(wc.getZoomFactor() - wanted) < 0.005) return false;
    wc.setZoomFactor(wanted);
    return true;
  }

  syncHostTabs(tabs: Iterable<{ readonly wc: Electron.WebContents | null }>, host: string, factor: number): void {
    for (const tab of tabs) {
      if (tab.wc && !tab.wc.isDestroyed() && zoomHostOf(tab.wc.getURL()) === host) tab.wc.setZoomFactor(factor);
    }
  }

  private load(): void {
    const parsed = readJson<unknown>(this.file, null);
    if (typeof parsed !== "object" || parsed === null) return;
    const raw = (parsed as { hosts?: unknown }).hosts;
    if (typeof raw !== "object" || raw === null) return;
    for (const [host, val] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof val === "number" && Number.isFinite(val) && Math.abs(val - 1) >= 0.005) {
        this.levels.set(host.toLowerCase(), clampZoom(val));
      }
    }
  }

  private save(): void {
    writeJson(this.file, { hosts: Object.fromEntries(this.levels.entries()) });
  }
}
