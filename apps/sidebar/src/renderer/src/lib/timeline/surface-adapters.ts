// Uniform, batch-first SurfaceAdapter registry across all 5 concrete workspace surface kinds
// (browser, agent, terminal, canvas, outliner). Keeps backing stores autonomous while providing
// one canonical interface for describe, link conversion, single/multi open, batch close, and rename.
import type { AgentTerminalSummary, AgentThreadSummary } from "@context/agents";
import type { BrowserTabSummary } from "$shared/browser-ipc";
import type { BatchRemoveTaskItemTarget } from "./model";
import { resolveDisplayTitle } from "./titles";
import {
  agentLinkKey,
  concreteSurfaceKey,
  terminalLinkKey,
  type CanvasBoardOption,
  type ConcretePaneSurface,
  type ConcreteSurfaceKind,
  type LiveTabRef,
  type OutlinerThreadOption,
  type PaneSurface,
  type TaskLinkRef,
} from "./types";

export interface SurfaceDescriptor {
  readonly kind: ConcreteSurfaceKind;
  readonly key: string;
  readonly icon: "globe" | "bot" | "pen" | "list-tree" | "terminal";
  readonly title: string;
  readonly subtitle: string;
  readonly renamable: boolean;
}

export interface SurfaceLookupContext {
  readonly liveTabs: readonly BrowserTabSummary[];
  readonly agentThreads: readonly AgentThreadSummary[];
  readonly canvasBoards: readonly CanvasBoardOption[];
  readonly outlinerThreads: readonly OutlinerThreadOption[];
  readonly terminals: readonly AgentTerminalSummary[];
}

export interface SurfaceOpenOptions {
  readonly split?: boolean;
  readonly workspaceId?: string | null;
}

export interface SurfaceCloseTarget {
  readonly taskId: string | null;
  readonly surface: ConcretePaneSurface;
  /** Optional archived flag for `All` sidebar agent rows (toggles archive/unarchive when `taskId === null`). */
  readonly archived?: boolean;
}

export interface SurfaceAdapterHost {
  readonly lookup: SurfaceLookupContext;
  readonly activeTaskId: string | null;
  readonly countTasksForSurface: (surface: PaneSurface) => number;
  readonly openBrowserTab: (uid: string, split: boolean, workspaceId?: string | null) => void;
  readonly openAgentThread: (
    environmentId: string,
    threadId: string,
    split: boolean,
    workspaceId?: string | null,
  ) => void;
  readonly openCanvasBoard: (boardId: string, split: boolean, workspaceId?: string | null) => void;
  readonly openOutlinerThread: (threadId: string, split: boolean, workspaceId?: string | null) => void;
  readonly openTerminal: (
    ref: {
      readonly environmentId: string;
      readonly threadId: string;
      readonly terminalId: string;
      readonly cwd?: string;
    },
    split: boolean,
    workspaceId?: string | null,
  ) => void;
  readonly openSurfacesAsSplit: (surfaces: readonly ConcretePaneSurface[], workspaceId?: string | null) => void;
  readonly removeTaskItemsBatch: (targets: readonly BatchRemoveTaskItemTarget[], mode: "soft" | "hard") => void;
  readonly closeBrowserTab: (uid: string) => void;
  readonly archiveAgent: (environmentId: string, threadId: string) => void;
  readonly unarchiveAgent: (environmentId: string, threadId: string) => void;
  readonly closeTerminal: (ref: {
    readonly environmentId: string;
    readonly threadId: string;
    readonly terminalId: string;
  }) => void;
  readonly renameSurface: (surface: ConcretePaneSurface, title: string) => Promise<void>;
  readonly pruneSlots: () => void;
}

export interface SurfaceAdapter<S extends ConcretePaneSurface = ConcretePaneSurface> {
  readonly kind: S["kind"];
  readonly icon: SurfaceDescriptor["icon"];
  readonly renamable: boolean;
  keyOf(surface: S): string;
  describe(surface: S, ctx: SurfaceLookupContext): SurfaceDescriptor;
  toLinkRef(surface: S, ctx: SurfaceLookupContext): TaskLinkRef;
  open(surface: S, opts: SurfaceOpenOptions, host: SurfaceAdapterHost): void;
  rename(surface: S, title: string, host: SurfaceAdapterHost): Promise<void>;
}

function findLiveTab(ctx: SurfaceLookupContext, uid: string): BrowserTabSummary | null {
  return ctx.liveTabs.find((t) => t.uid === uid) ?? null;
}

function findLiveAgent(ctx: SurfaceLookupContext, envId: string, threadId: string): AgentThreadSummary | null {
  return ctx.agentThreads.find((a) => a.environmentId === envId && a.threadId === threadId) ?? null;
}

function findLiveTerminal(
  ctx: SurfaceLookupContext,
  envId: string,
  threadId: string,
  terminalId: string,
): AgentTerminalSummary | null {
  const key = terminalLinkKey(envId, threadId, terminalId);
  return ctx.terminals.find((t) => terminalLinkKey(t.environmentId, t.threadId, t.terminalId) === key) ?? null;
}

const browserAdapter: SurfaceAdapter<Extract<ConcretePaneSurface, { kind: "browser" }>> = {
  kind: "browser",
  icon: "globe",
  renamable: false,
  keyOf: (s) => concreteSurfaceKey(s),
  describe(surface, ctx) {
    const tab = findLiveTab(ctx, surface.tabUid);
    const title = tab && tab.title.length > 0 ? tab.title : tab && tab.url.length > 0 ? tab.url : "Browser";
    return {
      kind: "browser",
      key: concreteSurfaceKey(surface),
      icon: "globe",
      title,
      subtitle: tab?.url ?? "",
      renamable: false,
    };
  },
  toLinkRef: (surface) => ({ kind: "browser", tabUid: surface.tabUid }),
  open: (surface, opts, host) => host.openBrowserTab(surface.tabUid, opts.split ?? false, opts.workspaceId),
  rename: () => Promise.resolve(),
};

const agentAdapter: SurfaceAdapter<Extract<ConcretePaneSurface, { kind: "agent" }>> = {
  kind: "agent",
  icon: "bot",
  renamable: true,
  keyOf: (s) => concreteSurfaceKey(s),
  describe(surface, ctx) {
    const info = findLiveAgent(ctx, surface.environmentId, surface.threadId);
    const subtitle = info ? `${info.projectName}, ${info.machineLabel}` : "";
    return {
      kind: "agent",
      key: concreteSurfaceKey(surface),
      icon: "bot",
      title: resolveDisplayTitle(info?.title, undefined, "New thread"),
      subtitle,
      renamable: true,
    };
  },
  toLinkRef(surface, ctx) {
    return {
      kind: "agent",
      environmentId: surface.environmentId,
      threadId: surface.threadId,
      title: this.describe(surface, ctx).title,
    };
  },
  open: (surface, opts, host) =>
    host.openAgentThread(surface.environmentId, surface.threadId, opts.split ?? false, opts.workspaceId),
  rename: (surface, title, host) => host.renameSurface(surface, title),
};

const terminalAdapter: SurfaceAdapter<Extract<ConcretePaneSurface, { kind: "terminal" }>> = {
  kind: "terminal",
  icon: "terminal",
  renamable: true,
  keyOf: (s) => concreteSurfaceKey(s),
  describe(surface, ctx) {
    const info = findLiveTerminal(ctx, surface.environmentId, surface.threadId, surface.terminalId);
    const title = resolveDisplayTitle(info?.title, undefined, "Terminal");
    const cwd = info?.cwd ?? surface.cwd ?? "";
    const shortCwd = cwd.replace(/^\/(?:Users|home)\/[^/]+/, "~");
    const subtitle = info ? `${info.machineLabel}${shortCwd ? `, ${shortCwd}` : ""}` : shortCwd || "Terminal";
    return { kind: "terminal", key: concreteSurfaceKey(surface), icon: "terminal", title, subtitle, renamable: true };
  },
  toLinkRef(surface, ctx) {
    const info = findLiveTerminal(ctx, surface.environmentId, surface.threadId, surface.terminalId);
    const cwd = info?.cwd ?? surface.cwd;
    return {
      kind: "terminal",
      environmentId: surface.environmentId,
      threadId: surface.threadId,
      terminalId: surface.terminalId,
      ...(cwd ? { cwd } : {}),
      title: this.describe(surface, ctx).title,
    };
  },
  open: (surface, opts, host) =>
    host.openTerminal(
      {
        environmentId: surface.environmentId,
        threadId: surface.threadId,
        terminalId: surface.terminalId,
        ...(surface.cwd ? { cwd: surface.cwd } : {}),
      },
      opts.split ?? false,
      opts.workspaceId,
    ),
  rename: (surface, title, host) => host.renameSurface(surface, title),
};

const canvasAdapter: SurfaceAdapter<Extract<ConcretePaneSurface, { kind: "canvas" }>> = {
  kind: "canvas",
  icon: "pen",
  renamable: true,
  keyOf: (s) => concreteSurfaceKey(s),
  describe(surface, ctx) {
    const info = ctx.canvasBoards.find((b) => b.id === surface.boardId) ?? null;
    return {
      kind: "canvas",
      key: concreteSurfaceKey(surface),
      icon: "pen",
      title: resolveDisplayTitle(info?.title, undefined, "Board"),
      subtitle: "Canvas",
      renamable: true,
    };
  },
  toLinkRef(surface, ctx) {
    return { kind: "canvas", boardId: surface.boardId, title: this.describe(surface, ctx).title };
  },
  open: (surface, opts, host) => host.openCanvasBoard(surface.boardId, opts.split ?? false, opts.workspaceId),
  rename: (surface, title, host) => host.renameSurface(surface, title),
};

const outlinerAdapter: SurfaceAdapter<Extract<ConcretePaneSurface, { kind: "outliner" }>> = {
  kind: "outliner",
  icon: "list-tree",
  renamable: true,
  keyOf: (s) => concreteSurfaceKey(s),
  describe(surface, ctx) {
    const info = ctx.outlinerThreads.find((o) => o.id === surface.threadId) ?? null;
    return {
      kind: "outliner",
      key: concreteSurfaceKey(surface),
      icon: "list-tree",
      title: resolveDisplayTitle(info?.title, undefined, "Note"),
      subtitle: "Outliner",
      renamable: true,
    };
  },
  toLinkRef(surface, ctx) {
    return { kind: "outliner", threadId: surface.threadId, title: this.describe(surface, ctx).title };
  },
  open: (surface, opts, host) => host.openOutlinerThread(surface.threadId, opts.split ?? false, opts.workspaceId),
  rename: (surface, title, host) => host.renameSurface(surface, title),
};

const ADAPTER_REGISTRY: {
  readonly [K in ConcreteSurfaceKind]: SurfaceAdapter<Extract<ConcretePaneSurface, { kind: K }>>;
} = {
  browser: browserAdapter,
  agent: agentAdapter,
  terminal: terminalAdapter,
  canvas: canvasAdapter,
  outliner: outlinerAdapter,
};

export function surfaceAdapterFor<K extends ConcreteSurfaceKind>(
  kind: K,
): SurfaceAdapter<Extract<ConcretePaneSurface, { kind: K }>> {
  return ADAPTER_REGISTRY[kind];
}

export function describeConcreteSurface(surface: ConcretePaneSurface, ctx: SurfaceLookupContext): SurfaceDescriptor {
  if (surface.kind === "browser") return browserAdapter.describe(surface, ctx);
  if (surface.kind === "agent") return agentAdapter.describe(surface, ctx);
  if (surface.kind === "terminal") return terminalAdapter.describe(surface, ctx);
  if (surface.kind === "canvas") return canvasAdapter.describe(surface, ctx);
  return outlinerAdapter.describe(surface, ctx);
}

export function concreteSurfaceToLinkRef(surface: ConcretePaneSurface, ctx: SurfaceLookupContext): TaskLinkRef {
  if (surface.kind === "browser") return browserAdapter.toLinkRef(surface, ctx);
  if (surface.kind === "agent") return agentAdapter.toLinkRef(surface, ctx);
  if (surface.kind === "terminal") return terminalAdapter.toLinkRef(surface, ctx);
  if (surface.kind === "canvas") return canvasAdapter.toLinkRef(surface, ctx);
  return outlinerAdapter.toLinkRef(surface, ctx);
}

function openConcreteSurface(surface: ConcretePaneSurface, opts: SurfaceOpenOptions, host: SurfaceAdapterHost): void {
  if (surface.kind === "browser") browserAdapter.open(surface, opts, host);
  else if (surface.kind === "agent") agentAdapter.open(surface, opts, host);
  else if (surface.kind === "terminal") terminalAdapter.open(surface, opts, host);
  else if (surface.kind === "canvas") canvasAdapter.open(surface, opts, host);
  else outlinerAdapter.open(surface, opts, host);
}

/** Open 1 surface via its adapter (plain or split) or 2+ surfaces together in one multi-pane split. */
export function openSurfacesBatch(
  surfaces: readonly ConcretePaneSurface[],
  opts: SurfaceOpenOptions,
  host: SurfaceAdapterHost,
): void {
  if (surfaces.length === 0) return;
  if (surfaces.length === 1) {
    const only = surfaces[0];
    if (only) openConcreteSurface(only, opts, host);
    return;
  }
  host.openSurfacesAsSplit(surfaces, opts.workspaceId);
}

/**
 * Batch soft (`dd`) or hard (`D`) close across any heterogeneous selection of surfaces.
 * Groups all timeline state mutations into a single `removeTaskItemsBatch` commit (1 undo frame)
 * and deduplicates side effects (browser closeTab, agent archive, terminal close).
 */
export function closeSurfacesBatch(
  targets: readonly SurfaceCloseTarget[],
  mode: "soft" | "hard",
  host: SurfaceAdapterHost,
): void {
  if (targets.length === 0) return;

  const timelineRemovals: BatchRemoveTaskItemTarget[] = [];
  const tabsToClose = new Set<string>();
  const agentsToArchive = new Map<string, { readonly environmentId: string; readonly threadId: string }>();
  const agentsToUnarchive = new Map<string, { readonly environmentId: string; readonly threadId: string }>();
  const terminalsToClose = new Map<
    string,
    { readonly environmentId: string; readonly threadId: string; readonly terminalId: string }
  >();

  for (const target of targets) {
    const { taskId, surface } = target;
    const item = concreteSurfaceToLinkRef(surface, host.lookup);

    if (surface.kind === "browser") {
      const liveTab = findLiveTab(host.lookup, surface.tabUid);
      if (mode === "hard") {
        if (taskId !== null) {
          timelineRemovals.push({
            taskId,
            item,
            allTasks: true,
            ...(liveTab?.url ? { tabUrl: liveTab.url } : {}),
          });
        }
        tabsToClose.add(surface.tabUid);
      } else {
        const shared = taskId !== null && host.countTasksForSurface(surface) > 1;
        if (shared && liveTab) {
          const ref: LiveTabRef = {
            uid: liveTab.uid,
            url: liveTab.url,
            title: liveTab.title,
            favicon: liveTab.favicon,
          };
          timelineRemovals.push({ taskId, item, sharedTab: ref });
        } else {
          tabsToClose.add(surface.tabUid);
        }
      }
      continue;
    }

    if (surface.kind === "agent") {
      const key = agentLinkKey(surface.environmentId, surface.threadId);
      if (taskId !== null) {
        timelineRemovals.push({ taskId, item, allTasks: mode === "hard" });
        if (mode === "hard")
          agentsToArchive.set(key, { environmentId: surface.environmentId, threadId: surface.threadId });
      } else if (target.archived) {
        agentsToUnarchive.set(key, { environmentId: surface.environmentId, threadId: surface.threadId });
      } else {
        agentsToArchive.set(key, { environmentId: surface.environmentId, threadId: surface.threadId });
      }
      continue;
    }

    if (surface.kind === "terminal") {
      const key = terminalLinkKey(surface.environmentId, surface.threadId, surface.terminalId);
      if (taskId !== null) {
        timelineRemovals.push({ taskId, item, allTasks: mode === "hard" });
      }
      if (mode === "hard" || taskId === null) {
        terminalsToClose.set(key, {
          environmentId: surface.environmentId,
          threadId: surface.threadId,
          terminalId: surface.terminalId,
        });
      }
      continue;
    }

    // Canvas & Outliner: durable documents; only unlink/close from task lists.
    if (taskId !== null) {
      timelineRemovals.push({ taskId, item, allTasks: mode === "hard" });
    }
  }

  if (timelineRemovals.length > 0) {
    host.removeTaskItemsBatch(timelineRemovals, mode);
  }
  for (const uid of tabsToClose) host.closeBrowserTab(uid);
  for (const ref of agentsToArchive.values()) host.archiveAgent(ref.environmentId, ref.threadId);
  for (const ref of agentsToUnarchive.values()) host.unarchiveAgent(ref.environmentId, ref.threadId);
  for (const ref of terminalsToClose.values()) host.closeTerminal(ref);
  host.pruneSlots();
}
