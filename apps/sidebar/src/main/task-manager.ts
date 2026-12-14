// Main-process Task Manager service + dedicated #tasks window (Levels 1–4):
// macOS phys_footprint, parallel own-renderer/CDP deep metrics, Level 3 shell telemetry,
// and unified CDP/inspector Level 4 GC, 15s allocation sampling, heap snapshots, and process control.
import { execFile } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import inspector from "node:inspector";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  app,
  BrowserWindow,
  nativeTheme,
  shell,
  webContents,
  type ProcessMetric,
  type Rectangle,
  type WebContents,
} from "electron";
import type { AppMemoryStats } from "$shared/stats";
import {
  analyzeProcessTrend,
  formatMemKb,
  type AllocationSampleReport,
  type ProcessRow,
  type ProcessSample,
  type TaskManagerAction,
  type TaskManagerActionResult,
  type TaskManagerSnapshot,
  type TaskProcessKind,
} from "$shared/task-manager";
import type { BrowserManager } from "./browser/manager.js";
import type { ContextWindow } from "./context-window.js";
import { watchRenderer } from "./diag.js";
import type { LiveFrameManager } from "./live-frames.js";
import type { PopOuts } from "./popout.js";
import { SessionStore } from "./session.js";
import type { SidebarWindow } from "./window.js";
import type { NativeWM } from "./wm.js";
import type { WritingWindows } from "./writing.js";

const OWN_PROBE_JS = `(() => { try {
  const o = {}, pm = performance && performance.memory;
  if (pm && typeof pm.usedJSHeapSize === "number") { o.jsHeapUsedKb = Math.round(pm.usedJSHeapSize / 1024); o.jsHeapTotalKb = Math.round(pm.totalJSHeapSize / 1024); }
  if (typeof document !== "undefined") o.domNodes = document.getElementsByTagName("*").length;
  const bm = window.sidebar?.blinkMemory?.();
  if (bm && typeof bm.allocated === "number") o.blinkAllocatedKb = Math.round(bm.allocated);
  const items = window.__contextMemoryProbe?.();
  if (Array.isArray(items)) o.shellItems = items;
  return o;
} catch { return null; } })()`;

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

type Attributed = Pick<
  ProcessRow,
  "kind" | "title" | "subtitle" | "webContentsId" | "tabUid" | "isSelf" | "sharedTitles"
> & { isOwn?: boolean };
type CdpHandle = {
  send: (m: string, p?: Record<string, unknown>) => Promise<unknown>;
  onChunk: (cb: (c: string) => void) => () => void;
  release: () => void;
};
type RawNode = {
  id?: number;
  selfSize?: number;
  callFrame?: { functionName?: string; url?: string; lineNumber?: number };
  children?: readonly RawNode[];
};
type RawProfile = { head?: RawNode; samples?: readonly { size?: number; nodeId?: number }[] };

const pick = (a: string | undefined, b: string) => (a?.length ? a : b);
const sleep = (ms: number) => new Promise<null>((r) => setTimeout(() => r(null), ms));
const hostOf = (raw: string) => {
  try {
    const u = new URL(raw);
    return /^(https?|chrome-extension):$/.test(u.protocol)
      ? u.hostname
      : u.origin === "null"
        ? raw.slice(0, 48)
        : u.origin;
  } catch {
    return raw.slice(0, 48);
  }
};

function findOrphanedCrashpads(): Promise<number[]> {
  if (process.platform !== "darwin") return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile("ps", ["-axo", "pid=,ppid=,etime=,command="], { timeout: 2500 }, (err, out) => {
      if (err || !out) return resolve([]);
      let mainSec = -1;
      const cands: [number, number][] = [];
      for (const line of out.split("\n")) {
        const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
        if (!m) continue;
        const [dStr, tStr] = (m[3] ?? "").includes("-") ? (m[3] ?? "").split("-") : ["0", m[3] ?? ""];
        const sec =
          (Number(dStr) || 0) * 86_400 + (tStr ?? "").split(":").reduce((a, v) => a * 60 + (Number(v) || 0), 0);
        const pid = Number(m[1]);
        if (pid === process.pid) mainSec = sec;
        else if (
          m[2] === "1" &&
          (m[4] ?? "").includes("Context.app") &&
          (m[4] ?? "").includes("chrome_crashpad_handler")
        )
          cands.push([pid, sec]);
      }
      resolve(mainSec < 0 ? [] : cands.filter(([, s]) => s > mainSec + 10).map(([p]) => p));
    });
  });
}

function readLocalT3(): { pid: number; origin: string } | null {
  const p = join(homedir(), ".t3", "userdata", "server-runtime.json");
  if (!existsSync(p)) return null;
  try {
    const r = JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
    if (typeof r.pid !== "number" || !Number.isInteger(r.pid) || r.pid <= 0 || typeof r.origin !== "string")
      return null;
    process.kill(r.pid, 0);
    return { pid: r.pid, origin: r.origin };
  } catch {
    return null;
  }
}

function summarizeProfile(profile: RawProfile) {
  const selfById = new Map<number, number>();
  for (const s of profile.samples ?? []) {
    if (typeof s.nodeId === "number" && typeof s.size === "number" && s.size > 0)
      selfById.set(s.nodeId, (selfById.get(s.nodeId) ?? 0) + s.size);
  }
  const agg = new Map<string, AllocationSampleReport["hotspots"][number]>();
  let total = 0;
  const walk = (n: RawNode | undefined) => {
    if (!n) return;
    const self = (n.selfSize ?? 0) + (typeof n.id === "number" ? (selfById.get(n.id) ?? 0) : 0);
    const fn = pick(n.callFrame?.functionName, "(anonymous)");
    if (self > 0 && fn !== "(root)" && fn !== "(program)" && fn !== "(idle)") {
      total += self;
      const url = n.callFrame?.url ?? "";
      const lineNumber = (n.callFrame?.lineNumber ?? 0) + 1;
      const key = `${fn}\0${url}\0${lineNumber}`;
      const cur = agg.get(key);
      if (cur) cur.selfKb += self / 1024;
      else agg.set(key, { functionName: fn, url, lineNumber, selfKb: self / 1024 });
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(profile.head);
  const hotspots = [...agg.values()]
    .sort((a, b) => b.selfKb - a.selfKb)
    .slice(0, 12)
    .map((h) => ({ ...h, selfKb: Math.round(h.selfKb * 10) / 10 }));
  return { totalKb: Math.round((total / 1024) * 10) / 10, hotspots };
}

function summarizeRows(
  rows: readonly { title: string; footprintKb: number; isSelf?: boolean }[],
  footprintSource: "phys_footprint" | "working_set",
  leakSuspectCount: number,
): Omit<AppMemoryStats, "samples" | "updatedAt"> {
  const counted = rows.filter((r) => !r.isSelf);
  return {
    totalGb: Math.round((counted.reduce((a, r) => a + r.footprintKb, 0) / 1_048_576) * 100) / 100,
    processCount: rows.length,
    leakSuspectCount,
    footprintSource,
    topConsumers: [...counted]
      .sort((a, b) => b.footprintKb - a.footprintKb)
      .slice(0, 3)
      .map((r) => ({ label: r.title, footprintMb: Math.round(r.footprintKb / 1024) })),
  };
}

export class TaskManagerService {
  private liveTimer: ReturnType<typeof setInterval> | null = null;
  private inflight: Promise<TaskManagerSnapshot> | null = null;
  private active = false;
  private deepMetricsEnabled = true;
  private readonly history = new Map<string, ProcessSample[]>();
  private readonly attached = new Set<WebContents>();
  private readonly watched = new WeakSet<WebContents>();
  private orphans: number[] = [];
  private sampler: {
    pid: number;
    title: string;
    startedAt: number;
    cdp: CdpHandle;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private lastAlloc: AllocationSampleReport | null = null;
  private lastSnap: TaskManagerSnapshot | null = null;

  constructor(private readonly deps: TaskManagerDeps) {}

  sampleAppSummary(): Omit<AppMemoryStats, "samples" | "updatedAt"> {
    if (this.active && this.lastSnap && Date.now() - this.lastSnap.at < 5_000) {
      return summarizeRows(
        this.lastSnap.processes,
        this.lastSnap.footprintSource,
        this.lastSnap.processes.filter((r) => r.leakLevel !== "none").length,
      );
    }
    const { items, footprints } = this.measureProcesses();
    const rows = items.map(({ m, attr }) => ({
      title: attr.title,
      isSelf: attr.isSelf,
      footprintKb: footprints?.[String(m.pid)]?.footprintKb ?? m.memory.workingSetSize,
    }));
    return summarizeRows(
      rows,
      footprints ? "phys_footprint" : "working_set",
      this.lastSnap?.processes.filter((r) => r.leakLevel !== "none").length ?? 0,
    );
  }

  setActive(active: boolean): void {
    if (this.active === active) return;
    this.active = active;
    if (active) {
      void findOrphanedCrashpads().then((p) => (this.orphans = p));
      void this.refresh();
      this.liveTimer = setInterval(() => void this.refresh(), 2_000);
      this.liveTimer.unref();
    } else {
      if (this.liveTimer) clearInterval(this.liveTimer);
      this.liveTimer = null;
      void this.stopSampling();
      for (const wc of [...this.attached]) this.detach(wc);
    }
  }

  dispose(): void {
    this.setActive(false);
  }
  getLatestSnapshot(): TaskManagerSnapshot | null {
    return this.lastSnap;
  }
  refresh(): Promise<TaskManagerSnapshot> {
    this.inflight ??= this.collectSnapshot().finally(() => (this.inflight = null));
    return this.inflight;
  }

  async performAction(a: TaskManagerAction): Promise<TaskManagerActionResult> {
    try {
      switch (a.kind) {
        case "set-deep-metrics":
          this.deepMetricsEnabled = a.enabled;
          if (!a.enabled) for (const wc of [...this.attached]) this.detach(wc);
          await this.refresh();
          return { ok: true };
        case "reveal-file":
          shell.showItemInFolder(a.path);
          return { ok: true };
        case "cleanup-crashpads": {
          let n = 0;
          for (const pid of await findOrphanedCrashpads()) {
            try {
              process.kill(pid, "SIGTERM");
              n += 1;
            } catch {
              /* Already exited. */
            }
          }
          this.orphans = await findOrphanedCrashpads();
          await this.refresh();
          return {
            ok: true,
            message: n ? `Cleaned up ${n} stale crashpad handler${n === 1 ? "" : "s"}.` : "None found.",
          };
        }
        case "reload": {
          const wc = webContents.fromId(a.webContentsId);
          if (!wc || wc.isDestroyed()) throw new Error("Process is no longer active.");
          wc.reload();
          return { ok: true, message: "Reloaded." };
        }
        case "focus":
          return this.focusTarget(a);
        case "kill":
          return await this.killTarget(a);
        case "gc":
          return await this.runGc(a.pid, a.webContentsId);
        case "snapshot":
          return await this.takeSnapshot(a.pid, a.webContentsId, a.title ?? "process");
        case "sample-start":
          return await this.startSampling(a.pid, a.webContentsId, a.title ?? "process");
        case "sample-stop":
          return await this.stopSampling();
      }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  private readFootprints(pids: readonly number[]) {
    try {
      const map = this.deps.getNative()?.processFootprints?.(pids);
      return map && Object.keys(map).length ? map : null;
    } catch {
      return null;
    }
  }

  private measureProcesses(extraPids: readonly number[] = []) {
    const metrics = app.getAppMetrics();
    const footprints = this.readFootprints([...metrics.map((m) => m.pid), ...extraPids]);
    const byPid = this.buildPidMap();
    return { footprints, items: metrics.map((m) => ({ m, attr: this.describe(m, byPid) })) };
  }

  private buildPidMap(): Map<number, Attributed[]> {
    const byPid = new Map<number, Attributed[]>();
    const add = (pid: number, t: Attributed) => {
      if (!Number.isInteger(pid) || pid <= 0) return;
      const list = byPid.get(pid);
      if (list) list.push(t);
      else byPid.set(pid, [t]);
    };
    const byWc = new Map<number, Attributed>();
    const mk = (kind: TaskProcessKind, title: string, subtitle?: string, extra?: Partial<Attributed>): Attributed => ({
      kind,
      title,
      subtitle,
      ...extra,
    });
    const reg = (id: number | undefined, t: Attributed) => {
      if (id !== undefined) byWc.set(id, { ...t, webContentsId: id });
    };

    const own = { isOwn: true };
    reg(this.deps.getSidebar()?.win.webContents.id, mk("sidebar", "Sidebar", "Docked strip", own));
    reg(
      this.deps.getContext()?.shellWebContents()?.id,
      mk("context", "Context Shell", "Agents, Canvas, Outliner, Terminals", own),
    );
    reg(
      this.deps.getContext()?.overlayWebContents()?.id,
      mk("context", "Context Overlay", "Floating switchers & menus", own),
    );
    reg(this.deps.getWriting()?.webContents()?.id, mk("writing", "Writing", "Notes window", own));
    reg(
      this.deps.getTaskManagerWebContents()?.id,
      mk("task-manager", "Task Manager", "This window", { isSelf: true, isOwn: true }),
    );
    for (const p of this.deps.getPopouts()?.inspectPopouts() ?? [])
      reg(p.webContentsId, mk("popout", pick(p.thread, "Popout Window"), undefined, own));
    for (const f of this.deps.getLiveFrames()?.inspectFrames() ?? [])
      reg(f.webContentsId, mk("live-frame", `Live Frame: ${f.title}`, hostOf(f.url)));

    const browser = this.deps.getBrowser();
    for (const t of browser?.pool.inspectLiveTabs() ?? []) {
      reg(
        t.webContentsId,
        mk("tab", pick(t.title, pick(hostOf(t.url), "Browser Tab")), hostOf(t.url), { tabUid: t.uid }),
      );
      if (t.devtoolsWebContentsId !== null)
        reg(t.devtoolsWebContentsId, mk("devtools", `DevTools: ${t.title}`, undefined, { tabUid: t.uid }));
    }
    const exts = new Map((browser?.browserSession.extensions.getAllExtensions() ?? []).map((e) => [e.id, e.name]));
    const allWcs = webContents.getAllWebContents().filter((wc) => !wc.isDestroyed());
    for (const sw of Object.values(browser?.browserSession.serviceWorkers.getAllRunning() ?? {})) {
      if (!sw.scope.startsWith("chrome-extension://") || typeof sw.renderProcessId !== "number") continue;
      const host = allWcs.find((w) => w.getProcessId() === sw.renderProcessId);
      const id = hostOf(sw.scope);
      if (host) add(host.getOSProcessId(), mk("extension", `Extension: ${exts.get(id) ?? id}`, "Service worker"));
    }
    for (const wc of allWcs) {
      const pid = wc.getOSProcessId();
      const url = wc.getURL();
      const known = byWc.get(wc.id);
      if (known) add(pid, known);
      else if (url.startsWith("chrome-extension://")) {
        const id = hostOf(url);
        const sub = wc.getType() === "backgroundPage" ? "Background page" : id;
        add(pid, mk("extension", `Extension: ${exts.get(id) ?? id}`, sub, { webContentsId: wc.id }));
      } else if (url.startsWith("devtools://"))
        add(pid, mk("devtools", pick(wc.getTitle(), "DevTools"), undefined, { webContentsId: wc.id }));
      else {
        const title = pick(wc.getTitle(), pick(hostOf(url), `Renderer (${wc.getType()})`));
        add(pid, mk("other", title, url ? hostOf(url) : undefined, { webContentsId: wc.id }));
      }

      try {
        for (const f of wc.mainFrame.framesInSubtree) {
          if (f === wc.mainFrame || !f.osProcessId || f.osProcessId === pid) continue;
          const h = hostOf(f.url);
          const item = f.url.startsWith("chrome-extension://")
            ? mk("extension", `Extension Frame: ${exts.get(h) ?? h}`, h)
            : mk("subframe", `Subframe: ${pick(h, "iframe")}`, known?.title);
          add(f.osProcessId, item);
        }
      } catch {
        /* Frame tree tearing down. */
      }
    }
    return byPid;
  }

  private describe(m: ProcessMetric, byPid: Map<number, Attributed[]>): Attributed {
    if (m.type === "Browser") return { kind: "main", title: "Context Main", subtitle: "Electron browser process" };
    if (m.type === "GPU") return { kind: "gpu", title: "GPU Process", subtitle: "Metal, WebGPU, compositor" };
    if (m.type === "Utility") {
      const title = pick(m.name, pick(m.serviceName, "Utility Service"));
      return {
        kind: "utility",
        title,
        subtitle: m.serviceName && m.serviceName !== title ? m.serviceName : "Chromium service",
      };
    }
    const list = byPid.get(m.pid);
    if (list?.[0]) return { ...list[0], sharedTitles: list.length > 1 ? list.slice(1).map((x) => x.title) : undefined };
    return {
      kind: "other",
      title: pick(m.name, m.type === "Tab" ? "Background Renderer" : m.type),
      subtitle: m.type === "Tab" ? pick(m.serviceName, "Spare or worker") : m.serviceName,
    };
  }

  private ensureDebugger(wc: WebContents): boolean {
    if (wc.isDestroyed() || wc.isDevToolsOpened()) return false;
    if (this.attached.has(wc)) return wc.debugger.isAttached();
    if (wc.debugger.isAttached()) return false;
    try {
      wc.debugger.attach("1.3");
      this.attached.add(wc);
      if (!this.watched.has(wc)) {
        this.watched.add(wc);
        wc.on("devtools-opened", () => this.detach(wc));
        wc.once("destroyed", () => this.attached.delete(wc));
        wc.debugger.on("detach", () => this.attached.delete(wc));
      }
      return true;
    } catch {
      return false;
    }
  }

  private detach(wc: WebContents): void {
    if (!this.attached.delete(wc)) return;
    try {
      if (!wc.isDestroyed() && wc.debugger.isAttached()) wc.debugger.detach();
    } catch {
      /* Already detached. */
    }
  }

  private openCdp(pid: number, wcId?: number): CdpHandle {
    if (pid === process.pid) {
      const s = new inspector.Session();
      s.connect();
      return {
        send: (m, p) => new Promise((res, rej) => s.post(m, p, (e, r) => (e ? rej(e) : res(r)))),
        onChunk: (cb) => {
          const fn = (m: { params?: { chunk?: string } }) => {
            if (typeof m.params?.chunk === "string") cb(m.params.chunk);
          };
          s.on("HeapProfiler.addHeapSnapshotChunk", fn);
          return () => s.off("HeapProfiler.addHeapSnapshotChunk", fn);
        },
        release: () => s.disconnect(),
      };
    }
    if (wcId === undefined) throw new Error("Action requires a JS renderer process.");
    const wc = webContents.fromId(wcId);
    if (!wc || wc.isDestroyed()) throw new Error("Renderer is no longer active.");
    if (wc.isDevToolsOpened()) throw new Error("Close DevTools on this tab first.");
    const keep = this.attached.has(wc) || this.deepMetricsEnabled;
    if (!this.ensureDebugger(wc)) throw new Error("Could not attach debugger.");
    return {
      send: (m, p) => wc.debugger.sendCommand(m, p),
      onChunk: (cb) => {
        const fn = (_e: Electron.Event, method: string, params: unknown) => {
          const chunk =
            method === "HeapProfiler.addHeapSnapshotChunk" && params && typeof params === "object"
              ? (params as { chunk?: unknown }).chunk
              : undefined;
          if (typeof chunk === "string") cb(chunk);
        };
        wc.debugger.on("message", fn);
        return () => wc.debugger.removeListener("message", fn);
      },
      release: () => {
        if (!keep) this.detach(wc);
      },
    };
  }

  private async withCdp(
    pid: number,
    wcId: number | undefined,
    fn: (cdp: CdpHandle) => Promise<TaskManagerActionResult>,
  ): Promise<TaskManagerActionResult> {
    const cdp = this.openCdp(pid, wcId);
    try {
      return await fn(cdp);
    } finally {
      cdp.release();
    }
  }

  private async probe(attr: Attributed): Promise<Partial<ProcessRow>> {
    const wc = attr.webContentsId !== undefined ? webContents.fromId(attr.webContentsId) : undefined;
    if (!wc || wc.isDestroyed()) return {};
    const devtoolsAttached = wc.isDevToolsOpened();
    const out: Partial<ProcessRow> = devtoolsAttached ? { devtoolsAttached: true } : {};
    if (attr.isOwn) {
      try {
        const own: unknown = await Promise.race([wc.executeJavaScript(OWN_PROBE_JS, false), sleep(500)]);
        if (own && typeof own === "object") Object.assign(out, own);
      } catch {
        /* Ignore transient probe errors. */
      }
    }
    if (this.deepMetricsEnabled && !attr.isSelf && !devtoolsAttached && this.ensureDebugger(wc)) {
      try {
        const fetchMetrics = async () =>
          (await Promise.race([wc.debugger.sendCommand("Performance.getMetrics"), sleep(600)])) as {
            metrics?: { name?: unknown; value?: unknown }[];
          } | null;
        let res = await fetchMetrics();
        if (!res?.metrics?.length) {
          await Promise.race([wc.debugger.sendCommand("Performance.enable"), sleep(600)]);
          res = await fetchMetrics();
        }
        const m = new Map<string, number>();
        for (const x of res?.metrics ?? []) {
          if (typeof x.name === "string" && typeof x.value === "number" && Number.isFinite(x.value))
            m.set(x.name, x.value);
        }
        const n = (k: string, div = 1) => (m.has(k) ? Math.round((m.get(k) ?? 0) / div) : undefined);
        out.jsHeapUsedKb = n("JSHeapUsedSize", 1024) ?? out.jsHeapUsedKb;
        out.jsHeapTotalKb = n("JSHeapTotalSize", 1024) ?? out.jsHeapTotalKb;
        out.domNodes = n("Nodes") ?? out.domNodes;
        out.jsEventListeners = n("JSEventListeners");
        out.documents = n("Documents");
      } catch {
        /* Ignore transient CDP errors. */
      }
    }
    return out;
  }

  private async collectSnapshot(): Promise<TaskManagerSnapshot> {
    const now = Date.now();
    const sidecar = readLocalT3();
    const { items, footprints } = this.measureProcesses(sidecar ? [sidecar.pid] : []);
    const mainMem = process.memoryUsage();
    const probed = await Promise.all(items.map(({ attr }) => this.probe(attr)));
    const activeKeys = new Set<string>();
    const track = (key: string, sample: ProcessSample, skipTrend?: boolean) => {
      activeKeys.add(key);
      const samples = [...(this.history.get(key) ?? []), sample].slice(-60);
      this.history.set(key, samples);
      return {
        samples,
        ...(skipTrend ? { growthMbPerHr: null, leakLevel: "none" as const } : analyzeProcessTrend(samples)),
      };
    };

    const rows: ProcessRow[] = items.map(({ m, attr }, i) => {
      const key =
        attr.kind === "main" ? "main" : attr.kind === "gpu" ? "gpu" : `pid:${m.pid}:${Math.round(m.creationTime)}`;
      const fp = footprints?.[String(m.pid)];
      const footprintKb = fp?.footprintKb ?? m.memory.workingSetSize;
      const extra: Partial<ProcessRow> =
        attr.kind === "main"
          ? {
              jsHeapUsedKb: Math.round(mainMem.heapUsed / 1024),
              jsHeapTotalKb: Math.round(mainMem.heapTotal / 1024),
              externalKb: Math.round(mainMem.external / 1024),
              arrayBuffersKb: Math.round(mainMem.arrayBuffers / 1024),
            }
          : (probed[i] ?? {});
      const { isOwn: _ignored, ...clean } = attr;
      return {
        key,
        pid: m.pid,
        ...clean,
        footprintKb,
        workingSetKb: fp?.residentKb ?? m.memory.workingSetSize,
        peakKb: Math.max(m.memory.peakWorkingSetSize, footprintKb),
        cpuPct: Math.round(m.cpu.percentCPUUsage * 10) / 10,
        ...extra,
        ...track(
          key,
          { at: now, footprintKb, domNodes: extra.domNodes, jsEventListeners: extra.jsEventListeners },
          attr.isSelf,
        ),
      };
    });

    const scFp = sidecar ? footprints?.[String(sidecar.pid)] : undefined;
    if (sidecar && scFp) {
      const key = `sidecar:t3:${sidecar.pid}`;
      rows.push({
        key,
        pid: sidecar.pid,
        kind: "sidecar",
        title: "Local T3 Server",
        subtitle: sidecar.origin,
        footprintKb: scFp.footprintKb,
        workingSetKb: scFp.residentKb,
        peakKb: scFp.footprintKb,
        cpuPct: 0,
        ...track(key, { at: now, footprintKb: scFp.footprintKb }),
      });
    }
    for (const k of this.history.keys()) if (!activeKeys.has(k)) this.history.delete(k);

    this.lastSnap = {
      at: now,
      footprintSource: footprints ? "phys_footprint" : "working_set",
      deepMetricsEnabled: this.deepMetricsEnabled,
      orphanedCrashpadCount: this.orphans.length,
      activeSamplingPid: this.sampler?.pid ?? null,
      lastAllocReport: this.lastAlloc,
      processes: rows,
    };
    this.deps.onSnapshot(this.lastSnap);
    return this.lastSnap;
  }

  private focusTarget(a: Extract<TaskManagerAction, { kind: "focus" }>): TaskManagerActionResult {
    if (a.tabUid) {
      this.deps.getContext()?.show({ kind: "browser" });
      this.deps.getBrowser()?.pool.select(a.tabUid, true);
      return { ok: true };
    }
    if (a.processKind === "context") {
      this.deps.getContext()?.show({ kind: "focus" });
      return { ok: true };
    }
    if (a.processKind === "sidebar") {
      this.deps.getSidebar()?.summon({ kind: "outline" });
      return { ok: true };
    }
    if (a.processKind === "writing") {
      const wc = this.deps.getWriting()?.webContents();
      if (wc && !wc.isDestroyed()) wc.focus();
      return { ok: true };
    }
    if (a.processKind === "popout" && a.webContentsId !== undefined)
      return { ok: this.deps.getPopouts()?.focusWebContents(a.webContentsId) ?? false };
    return { ok: false, message: "Cannot focus this process." };
  }

  private async killTarget(a: Extract<TaskManagerAction, { kind: "kill" }>): Promise<TaskManagerActionResult> {
    if (a.pid === process.pid) throw new Error("Cannot terminate the main process.");
    if (a.tabUid) {
      this.deps.getBrowser()?.pool.close(a.tabUid);
      await this.refresh();
      return { ok: true, message: "Closed browser tab." };
    }
    const wc = a.webContentsId !== undefined ? webContents.fromId(a.webContentsId) : undefined;
    if (wc && !wc.isDestroyed()) {
      this.detach(wc);
      wc.forcefullyCrashRenderer();
      setTimeout(() => void this.refresh(), 250);
      return { ok: true, message: "Ended renderer process." };
    }
    process.kill(a.pid, "SIGTERM");
    setTimeout(() => void this.refresh(), 250);
    return { ok: true, message: `Sent SIGTERM to PID ${a.pid}.` };
  }

  private runGc(pid: number, wcId?: number) {
    return this.withCdp(pid, wcId, async (cdp) => {
      const before = this.readFootprints([pid])?.[String(pid)]?.footprintKb;
      await cdp.send("HeapProfiler.collectGarbage");
      await sleep(120);
      const after = this.readFootprints([pid])?.[String(pid)]?.footprintKb;
      await this.refresh();
      const freed = before !== undefined && after !== undefined ? Math.max(0, Math.round(before - after)) : undefined;
      return {
        ok: true,
        message:
          freed === undefined
            ? "Garbage collection complete."
            : freed > 0
              ? `GC freed ${formatMemKb(freed)}`
              : "GC finished, 0 KB freed",
      };
    });
  }

  private profilePath(title: string, ext: string): string {
    const dir = join(app.getPath("logs"), "profiles");
    mkdirSync(dir, { recursive: true });
    const slug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 36) || "process";
    return join(dir, `${slug}-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.${ext}`);
  }

  private takeSnapshot(pid: number, wcId: number | undefined, title: string): Promise<TaskManagerActionResult> {
    const outPath = this.profilePath(title, "heapsnapshot");
    return this.withCdp(pid, wcId, async (cdp) => {
      const stream = createWriteStream(outPath, { encoding: "utf8" });
      const unsub = cdp.onChunk((chunk) => stream.write(chunk));
      try {
        await cdp.send("HeapProfiler.takeHeapSnapshot", { reportProgress: false, treatGlobalObjectsAsRoots: true });
        await new Promise<void>((res, rej) => {
          stream.on("error", rej);
          stream.end(() => res());
        });
        const sizeKb = Math.round(statSync(outPath).size / 1024);
        return { ok: true, savedPath: outPath, message: `Saved heap snapshot (${formatMemKb(sizeKb)})` };
      } catch (e) {
        stream.destroy();
        throw e;
      } finally {
        unsub();
      }
    });
  }

  private async startSampling(pid: number, wcId: number | undefined, title: string): Promise<TaskManagerActionResult> {
    if (this.sampler) await this.stopSampling();
    const cdp = this.openCdp(pid, wcId);
    try {
      await cdp.send("HeapProfiler.startSampling", { samplingInterval: 32_768 });
      const timer = setTimeout(() => void this.stopSampling(), 15_000);
      timer.unref();
      this.sampler = { pid, title, startedAt: Date.now(), cdp, timer };
      await this.refresh();
      return { ok: true, message: `Sampling ${title} allocations (15s)...` };
    } catch (e) {
      cdp.release();
      throw e;
    }
  }

  private async stopSampling(): Promise<TaskManagerActionResult> {
    const s = this.sampler;
    if (!s) return { ok: false, message: "No active allocation sampling." };
    this.sampler = null;
    clearTimeout(s.timer);
    let profile: RawProfile | null = null;
    try {
      profile =
        ((await s.cdp.send("HeapProfiler.stopSampling")) as { profile?: RawProfile } | undefined)?.profile ?? null;
    } finally {
      s.cdp.release();
    }
    if (!profile) {
      if (this.active) await this.refresh();
      return { ok: false, message: "Allocation sampling returned no profile." };
    }
    const { totalKb, hotspots } = summarizeProfile(profile);
    let savedPath: string | undefined;
    try {
      savedPath = this.profilePath(s.title, "heapprofile");
      writeFileSync(savedPath, JSON.stringify(profile), "utf8");
    } catch {
      savedPath = undefined;
    }
    this.lastAlloc = {
      pid: s.pid,
      processTitle: s.title,
      durationMs: Math.max(1, Date.now() - s.startedAt),
      totalAllocatedKb: totalKb,
      hotspots,
      savedPath,
      finishedAt: Date.now(),
    };
    if (this.active) await this.refresh();
    return { ok: true, allocReport: this.lastAlloc, savedPath };
  }
}

export class TaskManagerWindow {
  private win: BrowserWindow | null = null;
  private bounds: Rectangle | undefined;
  private readonly session: SessionStore<{ bounds?: Rectangle }>;

  constructor(
    private readonly o: {
      readonly preload: string;
      readonly page: string;
      readonly dir: string;
      readonly onOpenChange: (open: boolean) => void;
      readonly onWindowCreated?: (win: BrowserWindow) => void;
    },
  ) {
    this.session = new SessionStore(join(o.dir, "task-manager-window.json"), "task-manager", () => ({
      bounds: this.bounds,
    }));
    const raw = this.session.readRaw();
    if (raw && typeof raw === "object" && "bounds" in raw) this.bounds = (raw as { bounds?: Rectangle }).bounds;
  }

  webContents(): WebContents | null {
    return this.win && !this.win.isDestroyed() ? this.win.webContents : null;
  }
  send(channel: string, payload: unknown): void {
    this.webContents()?.send(channel, payload);
  }
  close(): void {
    if (this.win && !this.win.isDestroyed()) this.win.close();
  }

  show(): void {
    if (this.win && !this.win.isDestroyed()) {
      if (this.win.isMinimized()) this.win.restore();
      this.win.show();
      this.win.focus();
      return;
    }
    const win = new BrowserWindow({
      ...(this.bounds ?? { width: 860, height: 560 }),
      minWidth: 640,
      minHeight: 380,
      title: "Task Manager",
      titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
      trafficLightPosition: { x: 14, y: 13 },
      backgroundColor: nativeTheme.shouldUseDarkColors ? "#171717" : "#fafafa",
      show: false,
      webPreferences: { preload: this.o.preload, sandbox: false },
    });
    this.win = win;
    this.o.onWindowCreated?.(win);
    watchRenderer(win.webContents, "task-manager");
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    const sync = () => {
      if (!win.isDestroyed()) this.bounds = win.getBounds();
    };
    win.on("resize", sync);
    win.on("move", sync);
    this.session.watchWindow(win);
    win.once("ready-to-show", () => {
      if (!win.isDestroyed()) {
        win.show();
        win.focus();
      }
    });
    win.on("closed", () => {
      this.win = null;
      this.o.onOpenChange(false);
    });
    this.o.onOpenChange(true);
    void win.loadURL(`${this.o.page}#tasks`);
  }
}
