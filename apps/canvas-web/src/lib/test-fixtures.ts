import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compile } from "svelte/compiler";
import {
  type BoardSessionCallbacks,
  type BoardSessionDeps,
  type BoardSessionHooks,
  createBoardSessionManager,
  type SessionBridge,
  type SessionRenderer,
  type SessionSync,
} from "./board-session.ts";
import type { BoardSummary, FolderSummary } from "./boards-api.ts";
import { flushMicrotasks } from "./gpu/test-harness.ts";
import type { VisibleWidget, WidgetRuntimeCommit } from "./wasm/widget-types.ts";
import { createWidgetController } from "./widget-session.ts";

export { flushMicrotasks };

const COMPONENTS_DIR = resolve(import.meta.dirname, "components");
const noop = (): void => undefined;

export function compileSvelteComponent(fileName: string, generate: "client" | "server" = "client") {
  const filename = resolve(COMPONENTS_DIR, fileName);
  const source = readFileSync(filename, "utf8");
  const result = compile(source, { filename, generate, dev: false });
  return { source, js: result.js.code, warnings: result.warnings };
}

export function makeBoard(
  idOrOverrides?: string | Partial<BoardSummary>,
  title?: string,
  overrides?: boolean | Partial<BoardSummary>,
): BoardSummary {
  const base: BoardSummary = {
    id: "brd_123",
    title: "Board",
    parent_folder_id: null,
    tags: [],
    archived: false,
    server_seq: 1,
    node_count: 1,
    created_at_ms: 1,
    updated_at_ms: 1,
  };
  if (typeof idOrOverrides === "object") {
    return { ...base, ...idOrOverrides };
  }
  const extra = typeof overrides === "boolean" ? { archived: overrides } : overrides;
  return {
    ...base,
    ...(idOrOverrides !== undefined ? { id: idOrOverrides } : {}),
    ...(title !== undefined ? { title } : {}),
    ...extra,
  };
}

export function makeFolder(
  idOrOverrides?: string | Partial<FolderSummary>,
  name?: string,
  overrides?: number | Partial<FolderSummary>,
): FolderSummary {
  const base: FolderSummary = {
    id: "fld_123",
    name: "Work",
    parent_folder_id: null,
    sort_order: 0,
    board_count: 0,
    created_at_ms: 1,
    updated_at_ms: 1,
  };
  if (typeof idOrOverrides === "object") {
    return { ...base, ...idOrOverrides };
  }
  const extra = typeof overrides === "number" ? { sort_order: overrides } : overrides;
  return {
    ...base,
    ...(idOrOverrides !== undefined ? { id: idOrOverrides } : {}),
    ...(name !== undefined ? { name } : {}),
    ...extra,
  };
}

export function makeWidget(
  idOrOverrides?: string | Partial<VisibleWidget>,
  overrides?: Partial<VisibleWidget>,
): VisibleWidget {
  const base: VisibleWidget = {
    node_id: "widget-1",
    bundle_id: "ai.timer",
    title: "Focus Timer",
    html: "<div>25:00</div>",
    state_json: "{}",
    snapshot_data_url: null,
    summary: null,
    error_message: null,
    screen_x: 100,
    screen_y: 120,
    screen_width: 320,
    screen_height: 220,
    rotation_rad: 0,
    zoom: 1,
    is_selected: false,
    is_interacting: false,
  };
  if (typeof idOrOverrides === "string") {
    return { ...base, node_id: idOrOverrides, title: idOrOverrides, ...overrides };
  }
  return { ...base, ...idOrOverrides };
}

export interface MockBoardBridge extends SessionBridge {
  boardId: string;
  appliedPrefs: string[];
  readOnlyFlags: boolean[];
  toolModes: string[];
  disposed: boolean;
}

export interface MockBoardSync extends SessionSync {
  boardId: string;
  started: boolean;
  disposed: boolean;
  callbacks: BoardSessionCallbacks;
}

export function makeMockBoardBridge(id: string, onDispose: (id: string) => void = noop): MockBoardBridge {
  const b: MockBoardBridge = {
    boardId: id,
    appliedPrefs: [],
    readOnlyFlags: [],
    toolModes: [],
    disposed: false,
    canvas: {
      callJson: (raw) => {
        const req = JSON.parse(raw) as { op: string; prefs_json?: string; read_only?: boolean; mode?: string };
        if (req.op === "apply_tool_prefs" && req.prefs_json !== undefined) b.appliedPrefs.push(req.prefs_json);
        if (req.op === "set_read_only" && req.read_only !== undefined) b.readOnlyFlags.push(req.read_only);
        if (req.op === "set_tool_mode" && req.mode !== undefined) b.toolModes.push(req.mode);
        return "null";
      },
    },
    dispose: () => {
      b.disposed = true;
      onDispose(id);
    },
  };
  return b;
}

export function makeMockBoardSync(
  boardId: string,
  callbacks: BoardSessionCallbacks,
  onEvent: (kind: string) => void = noop,
): MockBoardSync {
  const s: MockBoardSync = {
    boardId,
    started: false,
    disposed: false,
    callbacks,
    start: () => {
      s.started = true;
      onEvent(`sync.start:${boardId}`);
    },
    dispose: () => {
      s.disposed = true;
      onEvent(`sync.dispose:${boardId}`);
    },
  };
  return s;
}

export function makeBoardSessionHarness(
  opts: {
    deps?: Partial<BoardSessionDeps<MockBoardBridge, SessionRenderer, MockBoardSync>>;
    hooks?: Partial<BoardSessionHooks<MockBoardBridge, SessionRenderer, MockBoardSync>>;
  } = {},
) {
  const bridges: MockBoardBridge[] = [];
  const syncs: MockBoardSync[] = [];
  const deps: BoardSessionDeps<MockBoardBridge, SessionRenderer, MockBoardSync> = {
    resolveSession: () =>
      Promise.resolve({ boardId: "home", isGuest: false, readOnly: false, nickname: null, guestError: null }),
    setGuestMode: noop,
    createRenderer: () => Promise.resolve({ dispose: noop }),
    createBridge: (id) => {
      const b = makeMockBoardBridge(id);
      bridges.push(b);
      return Promise.resolve(b);
    },
    loadPrefs: () => Promise.resolve(null),
    createSync: (_b, boardId, callbacks) => {
      const s = makeMockBoardSync(boardId, callbacks);
      syncs.push(s);
      return s;
    },
    listBoards: () => Promise.resolve([]),
    listFolders: () => Promise.resolve([]),
    createBoard: (input) => Promise.resolve(makeBoard("brd_created", input?.title ?? "Home")),
    writeUrlBoardId: noop,
    listenPopState: () => noop,
    ...opts.deps,
  };
  const hooks: BoardSessionHooks<MockBoardBridge, SessionRenderer, MockBoardSync> = {
    getToolMode: () => "select",
    onSessionResolved: noop,
    onResourcesChanged: noop,
    onBoardReady: noop,
    onMetadataChanged: noop,
    onStatusChange: noop,
    onRemoteUpdate: noop,
    onBoardDeletedNotice: noop,
    resetOverlays: noop,
    resetInput: noop,
    ...opts.hooks,
  };
  const mgr = createBoardSessionManager(deps, hooks);
  return { mgr, deps, hooks, bridges, syncs };
}

export function makeWidgetControllerHarness(
  initial: VisibleWidget[],
  opts: {
    beginAt?: (sx: number, sy: number, widgets: Map<string, VisibleWidget>) => string | null;
    extra?: Partial<Parameters<typeof createWidgetController>[0]>;
  } = {},
) {
  const widgets = new Map<string, VisibleWidget>(initial.map((w) => [w.node_id, w]));
  let activeId: string | null = null;
  const commits: WidgetRuntimeCommit[] = [];
  const runtimeCalls: string[] = [];
  const observed = { active: null as VisibleWidget | null, nonce: 0 };

  const ctrl = createWidgetController({
    readVisibleWidgets: () => [...widgets.values()],
    readActiveWidgetSession: () => {
      const w = activeId ? widgets.get(activeId) : undefined;
      return w ? { ...w, is_interacting: true } : null;
    },
    beginWidgetInteractionAt: (sx, sy) => {
      const nextId = opts.beginAt ? opts.beginAt(sx, sy, widgets) : null;
      if (!nextId) return null;
      activeId = nextId;
      for (const [id, w] of widgets) {
        widgets.set(id, { ...w, is_interacting: id === nextId });
      }
      return widgets.get(nextId) ?? null;
    },
    endWidgetInteraction: () => {
      const w = activeId ? widgets.get(activeId) : undefined;
      if (w && activeId) widgets.set(activeId, { ...w, is_interacting: false });
      activeId = null;
    },
    updateWidgetState: (nodeId, stateJson, summary) => {
      const w = widgets.get(nodeId);
      if (!w) return false;
      widgets.set(nodeId, { ...w, state_json: stateJson, summary: summary ?? w.summary });
      return true;
    },
    updateWidgetRuntime: (commit) => {
      commits.push(commit);
      runtimeCalls.push(commit.nodeId);
      const w = widgets.get(commit.nodeId);
      if (!w) return false;
      const nextSnap = commit.snapshotDataUrl !== undefined ? commit.snapshotDataUrl : w.snapshot_data_url;
      const rawErr = commit.errorMessage;
      const nextErr = rawErr === undefined ? w.error_message : rawErr?.trim() ? rawErr : null;
      widgets.set(commit.nodeId, {
        ...w,
        snapshot_data_url: nextSnap,
        ...(commit.snapshotDataUrl ? { has_snapshot: true } : {}),
        error_message: nextErr,
      });
      return true;
    },
    onWidgetsUpdated: (view) => {
      observed.active = view.active;
      observed.nonce = view.nonce;
    },
    onCommitUi: noop,
    ...opts.extra,
  });

  return {
    ctrl,
    widgets,
    commits,
    runtimeCalls,
    observed,
    getObservedActive: (): VisibleWidget | null => observed.active,
    getActiveId: () => activeId,
    setActiveId: (id: string | null) => {
      activeId = id;
    },
  };
}
