// Main-process Task Manager service for Context (Levels 1–4):
// - Level 1: exact macOS phys_footprint via native proc_pid_rusage (fallback: workingSetSize)
//            across every Electron process, WebContents, OOPIF subframe, extension SW, and local T3 sidecar.
// - Level 2: V8 heap / Blink / DOM / JS Event Listener counters via own-renderer probes & CDP Performance.getMetrics
//            (only while the Task Manager window is open; never collides with user DevTools).
// - Level 3: Context shell surface breakdown (Canvas WASM + WebGPU est., Agents, Terminals, Outliner, Live Frames).
// - Level 4: On-demand GC, Heap Snapshot (.heapsnapshot), 15s Allocation Sampling with live hotspot summary,
//            Reload / Focus / End Process, and orphaned crashpad cleanup.
import { execFile } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import inspector from "node:inspector";
import { homedir } from "node:os";
import { join } from "node:path";
import v8 from "node:v8";
import vm from "node:vm";
import { app, shell, webContents, type ProcessMetric, type WebContents } from "electron";
import {
  analyzeProcessTrend,
  type AllocationHotspot,
  type AllocationSampleReport,
  type AppMemorySummary,
  type ProcessRow,
  type ProcessSample,
  type RendererProbeResult,
  type TaskManagerAction,
  type TaskManagerActionResult,
  type TaskManagerSnapshot,
  type TaskProcessKind,
} from "$shared/task-manager";
import type { BrowserManager } from "./browser/manager.js";
import type { ContextWindow } from "./context-window.js";
import type { LiveFrameManager } from "./live-frames.js";
import type { PopOuts } from "./popout.js";
import type { SidebarWindow } from "./window.js";
import type { NativeWM } from "./wm.js";
import type { WritingWindows } from "./writing.js";

const LIVE_POLL_MS = 2_000;
const MAX_LIVE_SAMPLES = 60;
const ALLOC_SAMPLE_AUTO_STOP_MS = 15_000;
const ALLOC_SAMPLING_INTERVAL_BYTES = 32_768;

const OWN_RENDERER_PROBE_SCRIPT = `(() => {
  try {
    const out = {};
    const pm = performance && performance.memory;
    if (pm && typeof pm.usedJSHeapSize === "number") {
      out.jsHeapUsedKb = Math.round(pm.usedJSHeapSize / 1024);
      out.jsHeapTotalKb = Math.round(pm.totalJSHeapSize / 1024);
    }
    if (typeof document !== "undefined") {
      out.domNodes = document.getElementsByTagName("*").length;
    }
    const bm = window.sidebar && typeof window.sidebar.blinkMemory === "function" ? window.sidebar.blinkMemory() : null;
    if (bm && typeof bm.allocated === "number") out.blinkAllocatedKb = Math.round(bm.allocated);
    const shellProbe = window.__contextMemoryProbe;
    if (typeof shellProbe === "function") {
      const items = shellProbe();
      if (Array.isArray(items)) out.shellItems = items;
    }
    return out;
  } catch {
    return null;
  }
})()`;

export interface TaskManagerDeps {
  readonly getNative: () => NativeWM | null;
  readonly getSidebar: () => SidebarWindow | null;
  readonly getContext: () => ContextWindow | null;
  readonly getWriting: () => WritingWindows | null;
  readonly getPopouts: () => PopOuts | null;
  readonly getBrowser: () => BrowserManager | null;
  readonly getLiveFrames: () => LiveFrameManager | null;
  readonly getTaskManagerWebContents: () => WebContents | null;
  readonly onSnapshot: (snapshot: TaskManagerSnapshot) => void;
}

interface AttributedTarget {
  readonly kind: TaskProcessKind;
  readonly title: string;
  readonly subtitle?: string;
  readonly webContentsId?: number;
  readonly tabUid?: string;
  readonly extensionId?: string;
  readonly frameId?: string;
  readonly isSelf?: boolean;
  readonly isOwnRenderer?: boolean;
}

interface CdpMetrics {
  readonly jsHeapUsedKb?: number;
  readonly jsHeapTotalKb?: number;
  readonly domNodes?: number;
  readonly jsEventListeners?: number;
  readonly documents?: number;
}

interface ActiveAllocSampler {
  readonly pid: number;
  readonly processTitle: string;
  readonly startedAt: number;
  readonly webContents?: WebContents;
  readonly mainSession?: inspector.Session;
  readonly tempAttached: boolean;
  readonly timer: ReturnType<typeof setTimeout>;
}

interface RawSamplingNode {
  readonly id?: number;
  readonly selfSize?: number;
  readonly callFrame?: {
    readonly functionName?: string;
    readonly url?: string;
    readonly lineNumber?: number;
  };
  readonly children?: readonly RawSamplingNode[];
}

interface RawSamplingProfile {
  readonly head?: RawSamplingNode;
  readonly samples?: readonly { readonly size?: number; readonly nodeId?: number }[];
}

function hostFromUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.protocol === "http:" || u.protocol === "https:") return u.hostname;
    if (u.protocol === "chrome-extension:") return u.hostname;
    return u.origin === "null" ? raw.slice(0, 48) : u.origin;
  } catch {
    return raw.slice(0, 48);
  }
}

function safeFileSlug(label: string): string {
  const cleaned = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
  return cleaned || "process";
}

function parseElapsedSeconds(raw: string): number {
  const trimmed = raw.trim();
  let days = 0;
  let rest = trimmed;
  const dash = trimmed.indexOf("-");
  if (dash !== -1) {
    days = Number(trimmed.slice(0, dash)) || 0;
    rest = trimmed.slice(dash + 1);
  }
  const parts = rest.split(":").map((p) => Number(p) || 0);
  if (parts.length === 3) return days * 86_400 + (parts[0] ?? 0) * 3600 + (parts[1] ?? 0) * 60 + (parts[2] ?? 0);
  if (parts.length === 2) return days * 86_400 + (parts[0] ?? 0) * 60 + (parts[1] ?? 0);
  return days * 86_400 + (parts[0] ?? 0);
}

function findOrphanedCrashpadPids(): Promise<number[]> {
  if (process.platform !== "darwin") return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile("ps", ["-axo", "pid=,ppid=,etime=,command="], { timeout: 2500 }, (err, stdout) => {
      if (err || !stdout) {
        resolve([]);
        return;
      }
      const lines = stdout.split("\n");
      let mainElapsedSec = -1;
      const candidates: { pid: number; elapsedSec: number }[] = [];
      for (const line of lines) {
        const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
        if (!match) continue;
        const pid = Number(match[1]);
        const ppid = Number(match[2]);
        const elapsedSec = parseElapsedSeconds(match[3] ?? "");
        const cmd = match[4] ?? "";
        if (pid === process.pid) {
          mainElapsedSec = elapsedSec;
        } else if (ppid === 1 && cmd.includes("Context.app") && cmd.includes("chrome_crashpad_handler")) {
          candidates.push({ pid, elapsedSec });
        }
      }
      if (mainElapsedSec < 0) {
        resolve([]);
        return;
      }
      // Only crashpad handlers that predate the current Context main process by >10s are orphans.
      resolve(candidates.filter((c) => c.elapsedSec > mainElapsedSec + 10).map((c) => c.pid));
    });
  });
}

function readLocalT3SidecarPid(): { pid: number; origin: string } | null {
  const runtimePath = join(homedir(), ".t3", "userdata", "server-runtime.json");
  if (!existsSync(runtimePath)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(runtimePath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const rec = parsed as Record<string, unknown>;
    if (typeof rec.pid !== "number" || !Number.isInteger(rec.pid) || rec.pid <= 0) return null;
    if (typeof rec.origin !== "string") return null;
    process.kill(rec.pid, 0);
    return { pid: rec.pid, origin: rec.origin };
  } catch {
    return null;
  }
}

function summarizeSamplingProfile(profile: RawSamplingProfile): { totalKb: number; hotspots: AllocationHotspot[] } {
  const selfByNode = new Map<number, number>();
  for (const s of profile.samples ?? []) {
    if (typeof s.nodeId === "number" && typeof s.size === "number" && s.size > 0) {
      selfByNode.set(s.nodeId, (selfByNode.get(s.nodeId) ?? 0) + s.size);
    }
  }

  const agg = new Map<string, { functionName: string; url: string; lineNumber: number; self: number; total: number }>();
  let totalBytes = 0;

  const walk = (node: RawSamplingNode | undefined): number => {
    if (!node) return 0;
    const nodeSelf = (node.selfSize ?? 0) + (typeof node.id === "number" ? (selfByNode.get(node.id) ?? 0) : 0);
    let childrenTotal = 0;
    for (const child of node.children ?? []) childrenTotal += walk(child);
    const nodeTotal = nodeSelf + childrenTotal;
    const fn = node.callFrame?.functionName?.length ? node.callFrame.functionName : "(anonymous)";
    const url = node.callFrame?.url ?? "";
    const line = (node.callFrame?.lineNumber ?? 0) + 1;
    if (nodeSelf > 0 && fn !== "(root)" && fn !== "(program)" && fn !== "(idle)") {
      totalBytes += nodeSelf;
      const key = `${fn}\0${url}\0${line}`;
      const prev = agg.get(key);
      if (prev) {
        prev.self += nodeSelf;
        prev.total += nodeTotal;
      } else {
        agg.set(key, { functionName: fn, url, lineNumber: line, self: nodeSelf, total: nodeTotal });
      }
    }
    return nodeTotal;
  };

  walk(profile.head);
  const hotspots = [...agg.values()]
    .sort((a, b) => b.self - a.self || b.total - a.total)
    .slice(0, 12)
    .map((h) => ({
      functionName: h.functionName,
      url: h.url,
      lineNumber: h.lineNumber,
      selfKb: Math.round((h.self / 1024) * 10) / 10,
      totalKb: Math.round((h.total / 1024) * 10) / 10,
    }));
  return { totalKb: Math.round((totalBytes / 1024) * 10) / 10, hotspots };
}

function triggerMainProcessGc(): boolean {
  try {
    const g = globalThis as { gc?: () => void };
    if (typeof g.gc === "function") {
      g.gc();
      return true;
    }
    v8.setFlagsFromString("--expose_gc");
    const runGc = vm.runInNewContext("gc") as unknown;
    if (typeof runGc === "function") {
      (runGc as () => void)();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export class TaskManagerService {
  private liveTimer: ReturnType<typeof setInterval> | null = null;
  private inflight: Promise<TaskManagerSnapshot> | null = null;
  private active = false;
  private deepMetricsEnabled = true;
  private readonly history = new Map<string, ProcessSample[]>();
  private readonly attachedDebuggers = new Set<WebContents>();
  private readonly watchedDevTools = new WeakSet<WebContents>();
  private orphanedCrashpads: number[] = [];
  private activeSampler: ActiveAllocSampler | null = null;
  private lastAllocReport: AllocationSampleReport | null = null;
  private lastSnapshot: TaskManagerSnapshot | null = null;

  constructor(private readonly deps: TaskManagerDeps) {}

  /** Lightweight summary for the Sidebar bottom stats pod (zero CDP, zero subprocesses). */
  sampleAppSummary(): AppMemorySummary {
    const metrics = app.getAppMetrics();
    const pids = metrics.map((m) => m.pid);
    const footprints = this.readFootprints(pids);
    const footprintSource = footprints ? "phys_footprint" : "working_set";
    const labels = this.buildPidAttributionMap();

    let totalKb = 0;
    const consumers: { label: string; footprintMb: number; kind: TaskProcessKind }[] = [];
    for (const m of metrics) {
      const fp = footprints?.[String(m.pid)];
      const kb = fp ? fp.footprintKb : m.memory.workingSetSize;
      totalKb += kb;
      const attr = this.describeMetric(m, labels);
      if (attr.isSelf) continue;
      consumers.push({
        label: attr.title,
        footprintMb: Math.round(kb / 1024),
        kind: attr.kind,
      });
    }
    consumers.sort((a, b) => b.footprintMb - a.footprintMb);
    const leakSuspectCount = this.lastSnapshot?.leakSuspectCount ?? 0;
    return {
      totalGb: Math.round((totalKb / (1024 * 1024)) * 100) / 100,
      processCount: metrics.length,
      leakSuspectCount,
      footprintSource,
      topConsumers: consumers.slice(0, 3),
    };
  }

  /** Called when the Task Manager window opens or closes. Starts/stops 2s polling and CDP sessions. */
  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      void this.refreshOrphanCrashpads();
      void this.refresh();
      this.liveTimer = setInterval(() => {
        void this.refresh();
      }, LIVE_POLL_MS);
      this.liveTimer.unref();
    } else {
      if (this.liveTimer) {
        clearInterval(this.liveTimer);
        this.liveTimer = null;
      }
      void this.stopAllocationSampling();
      this.detachAllDebuggers();
    }
  }

  dispose(): void {
    this.setActive(false);
  }

  getLatestSnapshot(): TaskManagerSnapshot | null {
    return this.lastSnapshot;
  }

  async refresh(): Promise<TaskManagerSnapshot> {
    if (this.inflight) return this.inflight;
    const p = this.collectSnapshot().finally(() => {
      this.inflight = null;
    });
    this.inflight = p;
    return p;
  }

  async performAction(action: TaskManagerAction): Promise<TaskManagerActionResult> {
    if (action.kind === "set-deep-metrics") {
      this.deepMetricsEnabled = action.enabled;
      if (!action.enabled) this.detachAllDebuggers();
      await this.refresh();
      return { ok: true };
    }
    if (action.kind === "reveal-file") {
      shell.showItemInFolder(action.path);
      return { ok: true };
    }
    if (action.kind === "cleanup-crashpads") {
      return this.cleanupOrphanCrashpads();
    }
    if (action.kind === "focus") {
      return this.focusTarget(action);
    }
    if (action.kind === "reload") {
      const wc = webContents.fromId(action.webContentsId);
      if (!wc || wc.isDestroyed()) return { ok: false, message: "Process is no longer active." };
      wc.reload();
      return { ok: true, message: "Reloaded." };
    }
    if (action.kind === "kill") {
      return this.killTarget(action);
    }
    if (action.kind === "gc") {
      return this.runGc(action.pid, action.webContentsId);
    }
    if (action.kind === "snapshot") {
      return this.takeHeapSnapshot(action.pid, action.webContentsId, action.title);
    }
    if (action.kind === "sample-start") {
      return this.startAllocationSampling(action.pid, action.webContentsId, action.title);
    }
    return this.stopAllocationSampling();
  }

  private readFootprints(pids: readonly number[]): Record<string, { footprintKb: number; residentKb: number }> | null {
    const native = this.deps.getNative();
    if (!native?.processFootprints) return null;
    try {
      const map = native.processFootprints(pids);
      return Object.keys(map).length > 0 ? map : null;
    } catch {
      return null;
    }
  }

  private async refreshOrphanCrashpads(): Promise<void> {
    this.orphanedCrashpads = await findOrphanedCrashpadPids();
  }

  private async cleanupOrphanCrashpads(): Promise<TaskManagerActionResult> {
    const orphans = await findOrphanedCrashpadPids();
    let killed = 0;
    for (const pid of orphans) {
      try {
        process.kill(pid, "SIGTERM");
        killed += 1;
      } catch {
        // Already exited or not owned.
      }
    }
    this.orphanedCrashpads = await findOrphanedCrashpadPids();
    await this.refresh();
    return {
      ok: true,
      message: killed > 0 ? `Cleaned up ${killed} orphaned crashpad handler${killed === 1 ? "" : "s"}.` : "None found.",
    };
  }

  private buildPidAttributionMap(): Map<number, AttributedTarget[]> {
    const byPid = new Map<number, AttributedTarget[]>();
    const push = (pid: number, target: AttributedTarget): void => {
      if (!Number.isInteger(pid) || pid <= 0) return;
      const list = byPid.get(pid);
      if (list) list.push(target);
      else byPid.set(pid, [target]);
    };

    const sidebarWc = this.deps.getSidebar()?.win.webContents ?? null;
    const contextWc = this.deps.getContext()?.shellWebContents() ?? null;
    const writingWc = this.deps.getWriting()?.webContents() ?? null;
    const tmWc = this.deps.getTaskManagerWebContents();
    const browser = this.deps.getBrowser();
    const liveFrames = this.deps.getLiveFrames();
    const popouts = this.deps.getPopouts();

    const tabByWcId = new Map<number, { uid: string; title: string; url: string }>();
    const devtoolsByWcId = new Map<number, { uid: string; title: string }>();
    for (const t of browser?.pool.inspectLiveTabs() ?? []) {
      tabByWcId.set(t.webContentsId, { uid: t.uid, title: t.title, url: t.url });
      if (t.devtoolsWebContentsId !== null) {
        devtoolsByWcId.set(t.devtoolsWebContentsId, { uid: t.uid, title: t.title });
      }
    }

    const frameByWcId = new Map<number, { frameId: string; url: string; title: string }>();
    for (const f of liveFrames?.inspectFrames() ?? []) {
      frameByWcId.set(f.webContentsId, f);
    }

    const popoutByWcId = new Map<number, string>();
    for (const p of popouts?.inspectPopouts() ?? []) {
      popoutByWcId.set(p.webContentsId, p.thread);
    }

    const extById = new Map<string, string>();
    for (const ext of browser?.browserSession.extensions.getAllExtensions() ?? []) {
      extById.set(ext.id, ext.name);
    }

    // Running extension service workers (Chrome MV3 extensions)
    if (browser) {
      const runningSw = browser.browserSession.serviceWorkers.getAllRunning();
      for (const sw of Object.values(runningSw)) {
        if (!sw.scope.startsWith("chrome-extension://")) continue;
        const extId = hostFromUrl(sw.scope);
        const extName = extById.get(extId) ?? extId;
        // ServiceWorkerInfo.renderProcessId is Chromium's internal ID; match via WebContents below or label if OS pid matches.
        if (typeof sw.renderProcessId === "number") {
          for (const wc of webContents.getAllWebContents()) {
            if (!wc.isDestroyed() && wc.getProcessId() === sw.renderProcessId) {
              push(wc.getOSProcessId(), {
                kind: "extension",
                title: `Extension: ${extName}`,
                subtitle: "Service worker",
                extensionId: extId,
              });
              break;
            }
          }
        }
      }
    }

    for (const wc of webContents.getAllWebContents()) {
      if (wc.isDestroyed()) continue;
      const pid = wc.getOSProcessId();
      const url = wc.getURL();

      if (sidebarWc && wc.id === sidebarWc.id) {
        push(pid, {
          kind: "sidebar",
          title: "Sidebar",
          subtitle: "Docked strip",
          webContentsId: wc.id,
          isOwnRenderer: true,
        });
      } else if (contextWc && wc.id === contextWc.id) {
        push(pid, {
          kind: "context",
          title: "Context Shell",
          subtitle: "Agents, Canvas, Outliner, Terminals",
          webContentsId: wc.id,
          isOwnRenderer: true,
        });
      } else if (writingWc && wc.id === writingWc.id) {
        push(pid, {
          kind: "writing",
          title: "Writing",
          subtitle: "Notes window",
          webContentsId: wc.id,
          isOwnRenderer: true,
        });
      } else if (tmWc && wc.id === tmWc.id) {
        push(pid, {
          kind: "task-manager",
          title: "Task Manager",
          subtitle: "This window",
          webContentsId: wc.id,
          isSelf: true,
          isOwnRenderer: true,
        });
      } else if (popoutByWcId.has(wc.id)) {
        const thread = popoutByWcId.get(wc.id) ?? "";
        push(pid, {
          kind: "popout",
          title: thread ? `Popout: ${thread}` : "Popout Window",
          webContentsId: wc.id,
          isOwnRenderer: true,
        });
      } else if (tabByWcId.has(wc.id)) {
        const tab = tabByWcId.get(wc.id);
        if (tab) {
          push(pid, {
            kind: "tab",
            title: tab.title || hostFromUrl(tab.url) || "Browser Tab",
            subtitle: hostFromUrl(tab.url),
            webContentsId: wc.id,
            tabUid: tab.uid,
          });
        }
      } else if (devtoolsByWcId.has(wc.id)) {
        const dt = devtoolsByWcId.get(wc.id);
        push(pid, {
          kind: "devtools",
          title: dt ? `DevTools: ${dt.title}` : "DevTools",
          webContentsId: wc.id,
          tabUid: dt?.uid,
        });
      } else if (frameByWcId.has(wc.id)) {
        const f = frameByWcId.get(wc.id);
        if (f) {
          push(pid, {
            kind: "live-frame",
            title: `Live Frame: ${f.title}`,
            subtitle: hostFromUrl(f.url),
            webContentsId: wc.id,
            frameId: f.frameId,
          });
        }
      } else if (url.startsWith("chrome-extension://")) {
        const extId = hostFromUrl(url);
        const extName = extById.get(extId) ?? extId;
        push(pid, {
          kind: "extension",
          title: `Extension: ${extName}`,
          subtitle: wc.getType() === "backgroundPage" ? "Background page" : hostFromUrl(url),
          webContentsId: wc.id,
          extensionId: extId,
        });
      } else if (url.startsWith("devtools://")) {
        push(pid, { kind: "devtools", title: wc.getTitle() || "DevTools", webContentsId: wc.id });
      } else {
        push(pid, {
          kind: "other",
          title: wc.getTitle() || hostFromUrl(url) || `Renderer (${wc.getType()})`,
          subtitle: url ? hostFromUrl(url) : undefined,
          webContentsId: wc.id,
        });
      }

      // Cross-origin subframes (OOPIFs) running in separate OS processes
      try {
        for (const frame of wc.mainFrame.framesInSubtree) {
          if (frame === wc.mainFrame) continue;
          const framePid = frame.osProcessId;
          if (!framePid || framePid === pid) continue;
          const host = hostFromUrl(frame.url);
          if (frame.url.startsWith("chrome-extension://")) {
            const extName = extById.get(host) ?? host;
            push(framePid, {
              kind: "extension",
              title: `Extension Frame: ${extName}`,
              subtitle: host,
              extensionId: host,
            });
          } else {
            push(framePid, {
              kind: "subframe",
              title: `Subframe: ${host || "iframe"}`,
              subtitle: tabByWcId.get(wc.id)?.title,
            });
          }
        }
      } catch {
        // Frame tree may be tearing down during navigation.
      }
    }

    return byPid;
  }

  private describeMetric(
    metric: ProcessMetric,
    byPid: Map<number, AttributedTarget[]>,
  ): AttributedTarget & {
    readonly sharedTitles?: string[];
  } {
    if (metric.type === "Browser") {
      return { kind: "main", title: "Context Main", subtitle: "Electron browser process" };
    }
    if (metric.type === "GPU") {
      return { kind: "gpu", title: "GPU Process", subtitle: "Metal, WebGPU, compositor" };
    }
    if (metric.type === "Utility") {
      const label = metric.name?.length
        ? metric.name
        : metric.serviceName?.length
          ? metric.serviceName
          : "Utility Service";
      const subtitle = metric.serviceName && metric.serviceName !== label ? metric.serviceName : "Chromium service";
      return { kind: "utility", title: label, subtitle };
    }
    const matches = byPid.get(metric.pid);
    if (matches && matches.length > 0) {
      const primary = matches[0];
      if (!primary) return { kind: "other", title: metric.name?.length ? metric.name : metric.type };
      const sharedTitles = matches.length > 1 ? matches.slice(1).map((m) => m.title) : undefined;
      return { ...primary, ...(sharedTitles ? { sharedTitles } : {}) };
    }
    if (metric.type === "Tab") {
      // Unattributed Tab renderer is usually a spare Chromium renderer or an extension service worker.
      return {
        kind: "other",
        title: metric.name?.length ? metric.name : "Background Renderer",
        subtitle: metric.serviceName?.length ? metric.serviceName : "Spare or worker",
      };
    }
    return { kind: "other", title: metric.name?.length ? metric.name : metric.type, subtitle: metric.serviceName };
  }

  private async probeOwnRenderer(wc: WebContents): Promise<RendererProbeResult | null> {
    if (wc.isDestroyed()) return null;
    try {
      const res: unknown = await Promise.race([
        wc.executeJavaScript(OWN_RENDERER_PROBE_SCRIPT, false),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 500)),
      ]);
      if (!res || typeof res !== "object") return null;
      return res;
    } catch {
      return null;
    }
  }

  private ensureDebuggerAttached(wc: WebContents): boolean {
    if (wc.isDestroyed() || wc.isDevToolsOpened()) return false;
    if (this.attachedDebuggers.has(wc)) return wc.debugger.isAttached();
    if (wc.debugger.isAttached()) return false; // Owned by someone else (e.g. external CDP).
    try {
      wc.debugger.attach("1.3");
      this.attachedDebuggers.add(wc);
      if (!this.watchedDevTools.has(wc)) {
        this.watchedDevTools.add(wc);
        wc.on("devtools-opened", () => this.detachDebugger(wc));
        wc.once("destroyed", () => this.attachedDebuggers.delete(wc));
        wc.debugger.on("detach", () => this.attachedDebuggers.delete(wc));
      }
      return true;
    } catch {
      return false;
    }
  }

  private detachDebugger(wc: WebContents): void {
    if (!this.attachedDebuggers.has(wc)) return;
    this.attachedDebuggers.delete(wc);
    try {
      if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    } catch {
      // Ignore already-detached errors.
    }
  }

  private detachAllDebuggers(): void {
    for (const wc of [...this.attachedDebuggers]) this.detachDebugger(wc);
  }

  private async probeCdpMetrics(wc: WebContents): Promise<CdpMetrics | null> {
    if (!this.deepMetricsEnabled || wc.isDestroyed() || wc.isDevToolsOpened()) return null;
    if (!this.ensureDebuggerAttached(wc)) return null;
    try {
      const res: unknown = await Promise.race([
        wc.debugger.sendCommand("Performance.getMetrics"),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 600)),
      ]);
      const list =
        res && typeof res === "object" && "metrics" in res ? (res as { metrics?: unknown }).metrics : undefined;
      if (!Array.isArray(list) || list.length === 0) {
        await wc.debugger.sendCommand("Performance.enable");
        const retry: unknown = await wc.debugger.sendCommand("Performance.getMetrics");
        const retryList =
          retry && typeof retry === "object" && "metrics" in retry
            ? (retry as { metrics?: unknown }).metrics
            : undefined;
        return this.extractCdpMetrics(retryList);
      }
      return this.extractCdpMetrics(list);
    } catch {
      return null;
    }
  }

  private extractCdpMetrics(list: unknown): CdpMetrics | null {
    if (!Array.isArray(list) || list.length === 0) return null;
    const map = new Map<string, number>();
    for (const raw of list as readonly unknown[]) {
      if (!raw || typeof raw !== "object") continue;
      const item = raw as { name?: unknown; value?: unknown };
      if (typeof item.name === "string" && typeof item.value === "number" && Number.isFinite(item.value)) {
        map.set(item.name, item.value);
      }
    }
    const jsUsed = map.get("JSHeapUsedSize");
    const jsTotal = map.get("JSHeapTotalSize");
    const nodes = map.get("Nodes");
    const listeners = map.get("JSEventListeners");
    const docs = map.get("Documents");
    return {
      ...(jsUsed !== undefined ? { jsHeapUsedKb: Math.round(jsUsed / 1024) } : {}),
      ...(jsTotal !== undefined ? { jsHeapTotalKb: Math.round(jsTotal / 1024) } : {}),
      ...(nodes !== undefined ? { domNodes: Math.round(nodes) } : {}),
      ...(listeners !== undefined ? { jsEventListeners: Math.round(listeners) } : {}),
      ...(docs !== undefined ? { documents: Math.round(docs) } : {}),
    };
  }

  private async collectSnapshot(): Promise<TaskManagerSnapshot> {
    const now = Date.now();
    const metrics = app.getAppMetrics();
    const sidecar = readLocalT3SidecarPid();
    const allPids = metrics.map((m) => m.pid);
    if (sidecar && !allPids.includes(sidecar.pid)) allPids.push(sidecar.pid);
    const footprints = this.readFootprints(allPids);
    const footprintSource = footprints ? "phys_footprint" : "working_set";
    const attribution = this.buildPidAttributionMap();
    const mainMem = process.memoryUsage();

    const activeKeys = new Set<string>();
    const rows: ProcessRow[] = [];

    for (const m of metrics) {
      const attr = this.describeMetric(m, attribution);
      const key =
        attr.kind === "main" ? "main" : attr.kind === "gpu" ? "gpu" : `pid:${m.pid}:${Math.round(m.creationTime)}`;
      activeKeys.add(key);

      const fp = footprints?.[String(m.pid)];
      const footprintKb = fp ? fp.footprintKb : m.memory.workingSetSize;
      const workingSetKb = fp ? fp.residentKb : m.memory.workingSetSize;
      const peakKb = Math.max(m.memory.peakWorkingSetSize, footprintKb);
      const cpuPct = Math.round(m.cpu.percentCPUUsage * 10) / 10;

      let jsHeapUsedKb: number | undefined;
      let jsHeapTotalKb: number | undefined;
      let externalKb: number | undefined;
      let arrayBuffersKb: number | undefined;
      let blinkAllocatedKb: number | undefined;
      let domNodes: number | undefined;
      let jsEventListeners: number | undefined;
      let documents: number | undefined;
      let shellItems: ProcessRow["shellItems"];
      let devtoolsAttached = false;

      if (attr.kind === "main") {
        jsHeapUsedKb = Math.round(mainMem.heapUsed / 1024);
        jsHeapTotalKb = Math.round(mainMem.heapTotal / 1024);
        externalKb = Math.round(mainMem.external / 1024);
        arrayBuffersKb = Math.round(mainMem.arrayBuffers / 1024);
      } else if (attr.webContentsId !== undefined) {
        const wc = webContents.fromId(attr.webContentsId);
        if (wc && !wc.isDestroyed()) {
          devtoolsAttached = wc.isDevToolsOpened();
          if (attr.isOwnRenderer) {
            const own = await this.probeOwnRenderer(wc);
            if (own) {
              jsHeapUsedKb = own.jsHeapUsedKb;
              jsHeapTotalKb = own.jsHeapTotalKb;
              blinkAllocatedKb = own.blinkAllocatedKb;
              domNodes = own.domNodes;
              shellItems = own.shellItems;
            }
          }
          if (this.deepMetricsEnabled && !attr.isSelf && !devtoolsAttached) {
            const cdp = await this.probeCdpMetrics(wc);
            if (cdp) {
              jsHeapUsedKb = cdp.jsHeapUsedKb ?? jsHeapUsedKb;
              jsHeapTotalKb = cdp.jsHeapTotalKb ?? jsHeapTotalKb;
              domNodes = cdp.domNodes ?? domNodes;
              jsEventListeners = cdp.jsEventListeners;
              documents = cdp.documents;
            }
          }
        }
      }

      const sample: ProcessSample = {
        at: now,
        footprintKb,
        ...(jsHeapUsedKb !== undefined ? { jsHeapUsedKb } : {}),
        ...(domNodes !== undefined ? { domNodes } : {}),
        ...(jsEventListeners !== undefined ? { jsEventListeners } : {}),
      };
      const prevSamples = this.history.get(key) ?? [];
      const samples = [...prevSamples, sample].slice(-MAX_LIVE_SAMPLES);
      this.history.set(key, samples);
      const trend = attr.isSelf ? { growthMbPerHr: null, leakLevel: "none" as const } : analyzeProcessTrend(samples);

      const hasWc = attr.webContentsId !== undefined;
      const canProfile = (attr.kind === "main" || (hasWc && !devtoolsAttached)) && !attr.isSelf;

      rows.push({
        key,
        pid: m.pid,
        creationTime: m.creationTime,
        type: m.type,
        kind: attr.kind,
        title: attr.title,
        ...(attr.subtitle ? { subtitle: attr.subtitle } : {}),
        ...(attr.webContentsId !== undefined ? { webContentsId: attr.webContentsId } : {}),
        ...(attr.tabUid ? { tabUid: attr.tabUid } : {}),
        ...(attr.extensionId ? { extensionId: attr.extensionId } : {}),
        ...(attr.frameId ? { frameId: attr.frameId } : {}),
        ...(attr.isSelf ? { isSelf: true } : {}),
        footprintKb,
        workingSetKb,
        peakKb,
        cpuPct,
        ...(jsHeapUsedKb !== undefined ? { jsHeapUsedKb } : {}),
        ...(jsHeapTotalKb !== undefined ? { jsHeapTotalKb } : {}),
        ...(externalKb !== undefined ? { externalKb } : {}),
        ...(arrayBuffersKb !== undefined ? { arrayBuffersKb } : {}),
        ...(blinkAllocatedKb !== undefined ? { blinkAllocatedKb } : {}),
        ...(domNodes !== undefined ? { domNodes } : {}),
        ...(jsEventListeners !== undefined ? { jsEventListeners } : {}),
        ...(documents !== undefined ? { documents } : {}),
        ...(devtoolsAttached ? { devtoolsAttached: true } : {}),
        ...(shellItems && shellItems.length > 0 ? { shellItems } : {}),
        ...(attr.sharedTitles && attr.sharedTitles.length > 0 ? { sharedTitles: attr.sharedTitles } : {}),
        canKill: attr.kind !== "main" && !attr.isSelf,
        canReload: hasWc && attr.kind !== "task-manager",
        canFocus:
          attr.kind === "tab" ||
          attr.kind === "sidebar" ||
          attr.kind === "context" ||
          attr.kind === "writing" ||
          attr.kind === "popout",
        canGc: canProfile,
        canSnapshot: canProfile,
        canSampleAlloc: canProfile,
        samples,
        growthMbPerHr: trend.growthMbPerHr,
        leakLevel: trend.leakLevel,
        ...(trend.leakReason ? { leakReason: trend.leakReason } : {}),
      });
    }

    // Include local T3 server sidecar if running and measurable via native footprint
    if (sidecar && footprints?.[String(sidecar.pid)]) {
      const fp = footprints[String(sidecar.pid)];
      if (fp) {
        const key = `sidecar:t3:${sidecar.pid}`;
        activeKeys.add(key);
        const sample: ProcessSample = { at: now, footprintKb: fp.footprintKb };
        const samples = [...(this.history.get(key) ?? []), sample].slice(-MAX_LIVE_SAMPLES);
        this.history.set(key, samples);
        const trend = analyzeProcessTrend(samples);
        rows.push({
          key,
          pid: sidecar.pid,
          creationTime: 0,
          type: "Sidecar",
          kind: "sidecar",
          title: "Local T3 Server",
          subtitle: sidecar.origin,
          footprintKb: fp.footprintKb,
          workingSetKb: fp.residentKb,
          peakKb: fp.footprintKb,
          cpuPct: 0,
          canKill: false,
          canReload: false,
          canFocus: false,
          canGc: false,
          canSnapshot: false,
          canSampleAlloc: false,
          samples,
          growthMbPerHr: trend.growthMbPerHr,
          leakLevel: trend.leakLevel,
          ...(trend.leakReason ? { leakReason: trend.leakReason } : {}),
        });
      }
    }

    // Prune history for dead processes
    for (const k of this.history.keys()) {
      if (!activeKeys.has(k)) this.history.delete(k);
    }

    let totalFootprintKb = 0;
    let totalWorkingSetKb = 0;
    let totalCpuPct = 0;
    let leakSuspectCount = 0;
    for (const r of rows) {
      if (!r.isSelf) {
        totalFootprintKb += r.footprintKb;
        totalWorkingSetKb += r.workingSetKb;
        totalCpuPct += r.cpuPct;
      }
      if (r.leakLevel !== "none") leakSuspectCount += 1;
    }

    const snap: TaskManagerSnapshot = {
      at: now,
      totalFootprintKb,
      totalWorkingSetKb,
      totalCpuPct: Math.round(totalCpuPct * 10) / 10,
      processCount: rows.length,
      leakSuspectCount,
      footprintSource,
      deepMetricsEnabled: this.deepMetricsEnabled,
      orphanedCrashpadCount: this.orphanedCrashpads.length,
      activeSamplingPid: this.activeSampler?.pid ?? null,
      samplingStartedAt: this.activeSampler?.startedAt ?? null,
      lastAllocReport: this.lastAllocReport,
      processes: rows,
    };
    this.lastSnapshot = snap;
    this.deps.onSnapshot(snap);
    return snap;
  }

  private focusTarget(action: Extract<TaskManagerAction, { kind: "focus" }>): TaskManagerActionResult {
    if (action.tabUid) {
      const ctx = this.deps.getContext();
      const browser = this.deps.getBrowser();
      ctx?.show({ kind: "browser" });
      browser?.pool.select(action.tabUid, true);
      return { ok: true };
    }
    if (action.processKind === "context") {
      this.deps.getContext()?.show({ kind: "focus" });
      return { ok: true };
    }
    if (action.processKind === "sidebar") {
      this.deps.getSidebar()?.summon({ kind: "outline" });
      return { ok: true };
    }
    if (action.processKind === "writing") {
      const wc = this.deps.getWriting()?.webContents();
      if (wc && !wc.isDestroyed()) wc.focus();
      return { ok: true };
    }
    if (action.processKind === "popout" && action.webContentsId !== undefined) {
      return { ok: this.deps.getPopouts()?.focusWebContents(action.webContentsId) ?? false };
    }
    return { ok: false, message: "Cannot focus this process." };
  }

  private async killTarget(action: Extract<TaskManagerAction, { kind: "kill" }>): Promise<TaskManagerActionResult> {
    if (action.pid === process.pid) return { ok: false, message: "Cannot terminate the main process." };
    if (action.tabUid) {
      this.deps.getBrowser()?.pool.close(action.tabUid);
      await this.refresh();
      return { ok: true, message: "Closed browser tab." };
    }
    if (action.webContentsId !== undefined) {
      const wc = webContents.fromId(action.webContentsId);
      if (wc && !wc.isDestroyed()) {
        this.detachDebugger(wc);
        wc.forcefullyCrashRenderer();
        setTimeout(() => void this.refresh(), 250);
        return { ok: true, message: "Ended renderer process." };
      }
    }
    try {
      process.kill(action.pid, "SIGTERM");
      setTimeout(() => void this.refresh(), 250);
      return { ok: true, message: `Sent SIGTERM to PID ${action.pid}.` };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  private async runGc(pid: number, webContentsId?: number): Promise<TaskManagerActionResult> {
    const before = this.readFootprints([pid])?.[String(pid)]?.footprintKb;
    if (pid === process.pid) {
      const ok = triggerMainProcessGc();
      await new Promise((r) => setTimeout(r, 80));
      const after = this.readFootprints([pid])?.[String(pid)]?.footprintKb;
      await this.refresh();
      return {
        ok,
        ...(before !== undefined && after !== undefined ? { freedKb: Math.max(0, Math.round(before - after)) } : {}),
        message: ok ? "Garbage collection complete." : "V8 GC unavailable.",
      };
    }
    if (webContentsId === undefined) return { ok: false, message: "GC requires a JS renderer process." };
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return { ok: false, message: "Renderer is no longer active." };
    if (wc.isDevToolsOpened()) return { ok: false, message: "Close DevTools on this tab to run GC here." };
    const wasAttached = this.attachedDebuggers.has(wc);
    if (!this.ensureDebuggerAttached(wc)) return { ok: false, message: "Could not attach debugger for GC." };
    try {
      await wc.debugger.sendCommand("HeapProfiler.collectGarbage");
      await new Promise((r) => setTimeout(r, 150));
      const after = this.readFootprints([pid])?.[String(pid)]?.footprintKb;
      if (!wasAttached && !this.deepMetricsEnabled) this.detachDebugger(wc);
      await this.refresh();
      return {
        ok: true,
        ...(before !== undefined && after !== undefined ? { freedKb: Math.max(0, Math.round(before - after)) } : {}),
        message: "Garbage collection complete.",
      };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  private profilesDir(): string {
    const dir = join(app.getPath("logs"), "profiles");
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  private async takeHeapSnapshot(
    pid: number,
    webContentsId: number | undefined,
    title: string,
  ): Promise<TaskManagerActionResult> {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const outPath = join(this.profilesDir(), `${safeFileSlug(title)}-${stamp}.heapsnapshot`);

    if (pid === process.pid) {
      try {
        const written = v8.writeHeapSnapshot(outPath);
        const sizeKb = Math.round(statSync(written).size / 1024);
        return { ok: true, savedPath: written, sizeKb, message: "Main process heap snapshot saved." };
      } catch (e) {
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
    }

    if (webContentsId === undefined) return { ok: false, message: "Heap snapshots require a JS renderer." };
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return { ok: false, message: "Renderer is no longer active." };
    if (wc.isDevToolsOpened()) return { ok: false, message: "Close DevTools on this tab to capture a snapshot here." };
    const wasAttached = this.attachedDebuggers.has(wc);
    if (!this.ensureDebuggerAttached(wc)) return { ok: false, message: "Could not attach debugger for snapshot." };

    const stream = createWriteStream(outPath, { encoding: "utf8" });
    const onMessage = (_ev: Electron.Event, method: string, params: unknown) => {
      if (method === "HeapProfiler.addHeapSnapshotChunk" && params && typeof params === "object" && "chunk" in params) {
        const chunk = (params as { chunk?: unknown }).chunk;
        if (typeof chunk === "string") stream.write(chunk);
      }
    };
    wc.debugger.on("message", onMessage);
    try {
      await wc.debugger.sendCommand("HeapProfiler.takeHeapSnapshot", {
        reportProgress: false,
        treatGlobalObjectsAsRoots: true,
      });
      await new Promise<void>((resolve, reject) => {
        stream.end(() => resolve());
        stream.on("error", reject);
      });
      const sizeKb = Math.round(statSync(outPath).size / 1024);
      return { ok: true, savedPath: outPath, sizeKb, message: "Heap snapshot saved." };
    } catch (e) {
      stream.destroy();
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    } finally {
      wc.debugger.removeListener("message", onMessage);
      if (!wasAttached && !this.deepMetricsEnabled) this.detachDebugger(wc);
    }
  }

  private async startAllocationSampling(
    pid: number,
    webContentsId: number | undefined,
    title: string,
  ): Promise<TaskManagerActionResult> {
    if (this.activeSampler) await this.stopAllocationSampling();

    const startedAt = Date.now();
    const autoStop = () => {
      void this.stopAllocationSampling();
    };

    if (pid === process.pid) {
      const session = new inspector.Session();
      session.connect();
      try {
        await new Promise<void>((resolve, reject) => {
          session.post("HeapProfiler.startSampling", { samplingInterval: ALLOC_SAMPLING_INTERVAL_BYTES }, (err) =>
            err ? reject(err) : resolve(),
          );
        });
        const timer = setTimeout(autoStop, ALLOC_SAMPLE_AUTO_STOP_MS);
        timer.unref();
        this.activeSampler = { pid, processTitle: title, startedAt, mainSession: session, tempAttached: false, timer };
        await this.refresh();
        return { ok: true, message: "Sampling main process allocations (15s)..." };
      } catch (e) {
        session.disconnect();
        return { ok: false, message: e instanceof Error ? e.message : String(e) };
      }
    }

    if (webContentsId === undefined) return { ok: false, message: "Allocation sampling requires a JS renderer." };
    const wc = webContents.fromId(webContentsId);
    if (!wc || wc.isDestroyed()) return { ok: false, message: "Renderer is no longer active." };
    if (wc.isDevToolsOpened()) return { ok: false, message: "Close DevTools on this tab to sample allocations." };
    const wasAttached = this.attachedDebuggers.has(wc);
    if (!this.ensureDebuggerAttached(wc)) return { ok: false, message: "Could not attach debugger for sampling." };
    try {
      await wc.debugger.sendCommand("HeapProfiler.startSampling", {
        samplingInterval: ALLOC_SAMPLING_INTERVAL_BYTES,
      });
      const timer = setTimeout(autoStop, ALLOC_SAMPLE_AUTO_STOP_MS);
      timer.unref();
      this.activeSampler = {
        pid,
        processTitle: title,
        startedAt,
        webContents: wc,
        tempAttached: !wasAttached,
        timer,
      };
      await this.refresh();
      return { ok: true, message: `Sampling ${title} allocations (15s)...` };
    } catch (e) {
      if (!wasAttached && !this.deepMetricsEnabled) this.detachDebugger(wc);
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  private async stopAllocationSampling(): Promise<TaskManagerActionResult> {
    const sampler = this.activeSampler;
    if (!sampler) return { ok: false, message: "No active allocation sampling." };
    this.activeSampler = null;
    clearTimeout(sampler.timer);
    const durationMs = Math.max(1, Date.now() - sampler.startedAt);

    let profile: RawSamplingProfile | null = null;
    try {
      if (sampler.mainSession) {
        const res = await new Promise<{ profile?: RawSamplingProfile }>((resolve, reject) => {
          sampler.mainSession?.post("HeapProfiler.stopSampling", (err, result) => {
            if (err) {
              reject(err);
              return;
            }
            resolve(result);
          });
        });
        sampler.mainSession.disconnect();
        profile = res.profile ?? null;
      } else if (sampler.webContents && !sampler.webContents.isDestroyed()) {
        const res = (await sampler.webContents.debugger.sendCommand("HeapProfiler.stopSampling")) as {
          profile?: RawSamplingProfile;
        };
        profile = res.profile ?? null;
        if (sampler.tempAttached && !this.deepMetricsEnabled) this.detachDebugger(sampler.webContents);
      }
    } catch (e) {
      if (this.active) await this.refresh();
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }

    if (!profile) {
      if (this.active) await this.refresh();
      return { ok: false, message: "Allocation sampling returned no profile." };
    }

    const { totalKb, hotspots } = summarizeSamplingProfile(profile);
    let savedPath: string | undefined;
    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      savedPath = join(this.profilesDir(), `${safeFileSlug(sampler.processTitle)}-${stamp}.heapprofile`);
      writeFileSync(savedPath, JSON.stringify(profile), "utf8");
    } catch {
      savedPath = undefined;
    }

    const report: AllocationSampleReport = {
      pid: sampler.pid,
      processTitle: sampler.processTitle,
      durationMs,
      totalAllocatedKb: totalKb,
      hotspots,
      ...(savedPath ? { savedPath } : {}),
      finishedAt: Date.now(),
    };
    this.lastAllocReport = report;
    if (this.active) await this.refresh();
    return { ok: true, allocReport: report, ...(savedPath ? { savedPath } : {}) };
  }
}
