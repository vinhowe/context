// Pure binary split-tree operations, geometric focus navigation, and persistence for workspace panes.
import {
  agentLinkKey,
  terminalLinkKey,
  type LeafPaneNode,
  type PaneAxis,
  type PaneDirection,
  type PaneNode,
  type PaneSurface,
  type WorkspaceLayout,
} from "./types";

const MIN_RATIO = 0.15;
const MAX_RATIO = 0.85;
const DEFAULT_RATIO = 0.5;
const MAX_TREE_DEPTH = 6;

let paneSeq = 0;

function makePaneId(prefix = "pane"): string {
  paneSeq += 1;
  return `${prefix}_${Date.now().toString(36)}_${paneSeq.toString(36)}`;
}

function clampSplitRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return DEFAULT_RATIO;
  return Math.max(MIN_RATIO, Math.min(MAX_RATIO, Math.round(ratio * 1000) / 1000));
}

export function paneSurfaceKey(surface: PaneSurface): string | null {
  if (surface.kind === "browser") return `tab:${surface.tabUid}`;
  if (surface.kind === "agent") return `agent:${agentLinkKey(surface.environmentId, surface.threadId)}`;
  if (surface.kind === "canvas") return `canvas:${surface.boardId}`;
  if (surface.kind === "outliner") return `outliner:${surface.threadId}`;
  if (surface.kind === "terminal") {
    return `terminal:${terminalLinkKey(surface.environmentId, surface.threadId, surface.terminalId)}`;
  }
  return null;
}

export function singlePaneLayout(surface: PaneSurface, id = makePaneId()): WorkspaceLayout {
  return {
    root: { kind: "leaf", id, surface },
    focusedPaneId: id,
    zoomedPaneId: null,
  };
}

export function listLeaves(node: PaneNode): LeafPaneNode[] {
  if (node.kind === "leaf") return [node];
  return [...listLeaves(node.first), ...listLeaves(node.second)];
}

/** Leaves currently visible in `layout` (either the zoomed leaf or all leaves). */
function visibleLayoutLeaves(layout: WorkspaceLayout | undefined): readonly LeafPaneNode[] {
  if (!layout) return [];
  const zoomed = layout.zoomedPaneId ? findPaneById(layout.root, layout.zoomedPaneId) : null;
  return zoomed ? [zoomed] : listLeaves(layout.root);
}

/** Visible browser pane IDs, optionally filtered to tabs present in `liveTabs`. */
export function visibleBrowserPaneIdsForLayout(
  layout: WorkspaceLayout | undefined,
  liveTabs?: readonly { readonly uid: string }[],
): ReadonlySet<string> {
  const ids = new Set<string>();
  const known = liveTabs ? new Set(liveTabs.map((t) => t.uid)) : null;
  for (const leaf of visibleLayoutLeaves(layout)) {
    if (leaf.surface.kind === "browser" && (!known || known.has(leaf.surface.tabUid))) {
      ids.add(leaf.id);
    }
  }
  return ids;
}

/** Surface keys for all currently visible panes in `layout`. */
export function visibleSurfaceKeysForLayout(layout: WorkspaceLayout | undefined): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const leaf of visibleLayoutLeaves(layout)) {
    const key = paneSurfaceKey(leaf.surface);
    if (key) keys.add(key);
  }
  return keys;
}

/** Primary visible pane owning a single-instance surface (`canvas` or `outliner`), preferring focus. */
export function primaryPaneIdForKind(layout: WorkspaceLayout | undefined, kind: "canvas" | "outliner"): string | null {
  if (!layout) return null;
  const focused = findPaneById(layout.root, layout.focusedPaneId);
  if (focused?.surface.kind === kind) return focused.id;
  return visibleLayoutLeaves(layout).find((l) => l.surface.kind === kind)?.id ?? null;
}

/** True when at least one visible browser pane has a materialized (non-unloaded) tab. */
export function hasLiveBrowserHoleInLayout(
  layout: WorkspaceLayout | undefined,
  liveTabs: readonly { readonly uid: string; readonly unloaded?: boolean }[],
): boolean {
  const ready = new Set(liveTabs.filter((t) => !t.unloaded).map((t) => t.uid));
  return visibleLayoutLeaves(layout).some((leaf) => leaf.surface.kind === "browser" && ready.has(leaf.surface.tabUid));
}

export function findPaneById(node: PaneNode, paneId: string): LeafPaneNode | null {
  if (node.kind === "leaf") return node.id === paneId ? node : null;
  return findPaneById(node.first, paneId) ?? findPaneById(node.second, paneId);
}

function findPaneBySurfaceKey(node: PaneNode, key: string): LeafPaneNode | null {
  if (node.kind === "leaf") return paneSurfaceKey(node.surface) === key ? node : null;
  return findPaneBySurfaceKey(node.first, key) ?? findPaneBySurfaceKey(node.second, key);
}

export function findPaneByKind(node: PaneNode, kind: PaneSurface["kind"]): LeafPaneNode | null {
  if (node.kind === "leaf") return node.surface.kind === kind ? node : null;
  return findPaneByKind(node.first, kind) ?? findPaneByKind(node.second, kind);
}

function mapTree(node: PaneNode, fn: (leaf: LeafPaneNode) => PaneNode): PaneNode {
  if (node.kind === "leaf") return fn(node);
  const first = mapTree(node.first, fn);
  const second = mapTree(node.second, fn);
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

function normalizeLayout(
  root: PaneNode,
  focusedPaneId: string,
  zoomedPaneId: string | null,
  label?: string,
): WorkspaceLayout {
  const leaves = listLeaves(root);
  const validFocus = leaves.some((l) => l.id === focusedPaneId) ? focusedPaneId : (leaves[0]?.id ?? focusedPaneId);
  const validZoom =
    leaves.length > 1 && zoomedPaneId && leaves.some((l) => l.id === zoomedPaneId) ? zoomedPaneId : null;
  const trimmedLabel = label?.trim();
  return {
    root,
    focusedPaneId: validFocus,
    zoomedPaneId: validZoom,
    ...(leaves.length > 1 && trimmedLabel ? { label: trimmedLabel } : {}),
  };
}

export function setLayoutLabel(layout: WorkspaceLayout, label: string | undefined): WorkspaceLayout {
  const trimmed = label?.trim();
  const nextLabel = trimmed && listLeaves(layout.root).length > 1 ? trimmed : undefined;
  if (layout.label === nextLabel) return layout;
  const { label: _prev, ...rest } = layout;
  return nextLabel ? { ...rest, label: nextLabel } : rest;
}

/** Swap the leaf matching `surfaceKey` with its adjacent leaf (`delta`: -1 up/left, +1 down/right); null at boundary. */
export function swapAdjacentLeaves(layout: WorkspaceLayout, surfaceKey: string, delta: -1 | 1): WorkspaceLayout | null {
  const leaves = listLeaves(layout.root);
  const idx = leaves.findIndex((l) => paneSurfaceKey(l.surface) === surfaceKey);
  const swapIdx = idx + delta;
  if (idx < 0 || swapIdx < 0 || swapIdx >= leaves.length) return null;
  const a = leaves[idx];
  const b = leaves[swapIdx];
  if (!a || !b) return null;
  const root = mapTree(layout.root, (leaf) => {
    if (leaf.id === a.id) return { ...leaf, surface: b.surface };
    if (leaf.id === b.id) return { ...leaf, surface: a.surface };
    return leaf;
  });
  const focusedPaneId =
    layout.focusedPaneId === a.id ? b.id : layout.focusedPaneId === b.id ? a.id : layout.focusedPaneId;
  return normalizeLayout(root, focusedPaneId, layout.zoomedPaneId, layout.label);
}

function axisSpan(node: PaneNode, axis: PaneAxis): number {
  if (node.kind === "leaf" || node.axis !== axis) return 1;
  return axisSpan(node.first, axis) + axisSpan(node.second, axis);
}

/** Equalize split ratios across contiguous same-axis chains (tmux even-horizontal / even-vertical). */
function balanceAxisRatios(node: PaneNode): PaneNode {
  if (node.kind === "leaf") return node;
  const first = balanceAxisRatios(node.first);
  const second = balanceAxisRatios(node.second);
  const wFirst = axisSpan(first, node.axis);
  const wSecond = axisSpan(second, node.axis);
  const ratio = clampSplitRatio(wFirst / (wFirst + wSecond));
  if (first === node.first && second === node.second && ratio === node.ratio) return node;
  return { ...node, first, second, ratio };
}

export function splitPane(
  layout: WorkspaceLayout,
  targetPaneId: string,
  axis: PaneAxis,
  newSurface: PaneSurface = { kind: "picker" },
  side: "before" | "after" = "after",
): WorkspaceLayout {
  const newLeafId = makePaneId();
  const splitId = makePaneId("split");
  const newLeaf: LeafPaneNode = { kind: "leaf", id: newLeafId, surface: newSurface };
  const root = mapTree(layout.root, (leaf) => {
    if (leaf.id !== targetPaneId) return leaf;
    return {
      kind: "split",
      id: splitId,
      axis,
      ratio: DEFAULT_RATIO,
      first: side === "before" ? newLeaf : leaf,
      second: side === "before" ? leaf : newLeaf,
    };
  });
  if (root === layout.root) return layout;
  return normalizeLayout(balanceAxisRatios(root), newLeafId, null, layout.label);
}

/** Insert `surface` beside `targetPaneId` (or move it there if it already exists elsewhere in `layout`). */
export function moveOrInsertInLayout(
  layout: WorkspaceLayout,
  surface: PaneSurface,
  targetPaneId: string,
  axis: PaneAxis,
  side: "before" | "after" = "after",
): WorkspaceLayout {
  const key = paneSurfaceKey(surface);
  const existing = key ? findPaneBySurfaceKey(layout.root, key) : null;
  if (existing) {
    if (existing.id === targetPaneId) return layout;
    const without = closePane(layout, existing.id);
    if (!without) return layout;
    const split = splitPane(without, targetPaneId, axis, surface, side);
    return layout.label ? setLayoutLabel(split, layout.label) : split;
  }
  return splitPane(layout, targetPaneId, axis, surface, side);
}

function removeLeaf(node: PaneNode, paneId: string): PaneNode | null {
  if (node.kind === "leaf") return node.id === paneId ? null : node;
  const first = removeLeaf(node.first, paneId);
  const second = removeLeaf(node.second, paneId);
  if (first === null) return second;
  if (second === null) return first;
  if (first === node.first && second === node.second) return node;
  return { ...node, first, second };
}

export function closePane(layout: WorkspaceLayout, targetPaneId: string): WorkspaceLayout | null {
  const leaves = listLeaves(layout.root);
  if (leaves.length <= 1) return null;
  const idx = leaves.findIndex((l) => l.id === targetPaneId);
  if (idx < 0) return layout;
  const nextRoot = removeLeaf(layout.root, targetPaneId);
  if (!nextRoot) return null;
  const fallback = leaves[idx - 1]?.id ?? leaves[idx + 1]?.id ?? "";
  const nextFocus = layout.focusedPaneId === targetPaneId ? fallback : layout.focusedPaneId;
  return normalizeLayout(balanceAxisRatios(nextRoot), nextFocus, layout.zoomedPaneId, layout.label);
}

export function setPaneSurface(layout: WorkspaceLayout, paneId: string, surface: PaneSurface): WorkspaceLayout {
  const root = mapTree(layout.root, (leaf) => (leaf.id === paneId ? { ...leaf, surface } : leaf));
  const zoomedPaneId = layout.zoomedPaneId && layout.zoomedPaneId !== paneId ? null : layout.zoomedPaneId;
  return { ...layout, root, focusedPaneId: paneId, zoomedPaneId };
}

function replacementTargetPaneId(layout: WorkspaceLayout, kind: PaneSurface["kind"]): string {
  const focused = findPaneById(layout.root, layout.focusedPaneId);
  if (focused && focused.surface.kind !== "picker" && focused.surface.kind !== kind) {
    const sameKind = findPaneByKind(layout.root, kind);
    if (sameKind) return sameKind.id;
  }
  return layout.focusedPaneId;
}

/**
 * Open `surface` in the layout:
 * - If already visible in a pane, focus that pane.
 * - For explicit splits, split the focused pane.
 * - Otherwise prefer filling a focused picker, else replacing a pane of the same kind
 *   (so clicking a browser tab doesn't clobber a focused Agent pane), else the focused pane.
 */
export function openSurfaceInLayout(
  layout: WorkspaceLayout | undefined,
  surface: PaneSurface,
  mode: "focus-or-replace" | "split-right" | "split-down" = "focus-or-replace",
): WorkspaceLayout {
  if (!layout) return singlePaneLayout(surface);
  const key = paneSurfaceKey(surface);
  const existing = key ? findPaneBySurfaceKey(layout.root, key) : null;
  if (existing) return focusPane(layout, existing.id);
  if (mode === "split-right" || mode === "split-down") {
    const focused = findPaneById(layout.root, layout.focusedPaneId);
    if (focused?.surface.kind === "picker") return setPaneSurface(layout, focused.id, surface);
    return splitPane(layout, layout.focusedPaneId, mode === "split-right" ? "row" : "col", surface);
  }
  return setPaneSurface(layout, replacementTargetPaneId(layout, surface.kind), surface);
}

/**
 * Reflect a browser-initiated active tab change (Cmd+Opt+Arrows, Cmd+1..9, Cmd+Click new tab,
 * or close-tab fallback) into the layout without clobbering non-browser workspaces.
 */
export function syncBrowserTabInLayout(layout: WorkspaceLayout, tabUid: string): WorkspaceLayout {
  const surface: PaneSurface = { kind: "browser", tabUid };
  const existing = findPaneBySurfaceKey(layout.root, `tab:${tabUid}`);
  if (existing) return focusPane(layout, existing.id);
  const focused = findPaneById(layout.root, layout.focusedPaneId);
  if (focused && (focused.surface.kind === "browser" || focused.surface.kind === "picker")) {
    return setPaneSurface(layout, focused.id, surface);
  }
  const browserPane = findPaneByKind(layout.root, "browser");
  if (browserPane) return setPaneSurface(layout, browserPane.id, surface);
  return layout;
}

export function setSplitRatio(layout: WorkspaceLayout, splitId: string, ratio: number): WorkspaceLayout {
  const clamped = clampSplitRatio(ratio);
  const walk = (node: PaneNode): PaneNode => {
    if (node.kind === "leaf") return node;
    const first = walk(node.first);
    const second = walk(node.second);
    if (node.id === splitId) return { ...node, ratio: clamped, first, second };
    if (first === node.first && second === node.second) return node;
    return { ...node, first, second };
  };
  const root = walk(layout.root);
  return root === layout.root ? layout : { ...layout, root };
}

export function focusPane(layout: WorkspaceLayout, paneId: string): WorkspaceLayout {
  if (!findPaneById(layout.root, paneId)) return layout;
  const zoomed = layout.zoomedPaneId && layout.zoomedPaneId !== paneId ? null : layout.zoomedPaneId;
  if (layout.focusedPaneId === paneId && layout.zoomedPaneId === zoomed) return layout;
  return { ...layout, focusedPaneId: paneId, zoomedPaneId: zoomed };
}

export function toggleZoom(layout: WorkspaceLayout, paneId = layout.focusedPaneId): WorkspaceLayout {
  const leaves = listLeaves(layout.root);
  if (leaves.length <= 1) return layout.zoomedPaneId ? { ...layout, zoomedPaneId: null } : layout;
  if (!leaves.some((l) => l.id === paneId)) return layout;
  return { ...layout, focusedPaneId: paneId, zoomedPaneId: layout.zoomedPaneId === paneId ? null : paneId };
}

export function cycleFocus(layout: WorkspaceLayout, delta: -1 | 1): WorkspaceLayout {
  const leaves = listLeaves(layout.root);
  if (leaves.length <= 1) return layout;
  const cur = leaves.findIndex((l) => l.id === layout.focusedPaneId);
  const nextIdx = ((cur < 0 ? 0 : cur) + delta + leaves.length) % leaves.length;
  const next = leaves[nextIdx];
  return next ? focusPane(layout, next.id) : layout;
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface PaneRect extends Box {
  readonly id: string;
}

function collectRects(node: PaneNode, box: Box, out: PaneRect[]): void {
  if (node.kind === "leaf") {
    out.push({ id: node.id, ...box });
    return;
  }
  if (node.axis === "row") {
    const w1 = box.w * node.ratio;
    collectRects(node.first, { ...box, w: w1 }, out);
    collectRects(node.second, { ...box, x: box.x + w1, w: box.w - w1 }, out);
  } else {
    const h1 = box.h * node.ratio;
    collectRects(node.first, { ...box, h: h1 }, out);
    collectRects(node.second, { ...box, y: box.y + h1, h: box.h - h1 }, out);
  }
}

function candidateScore(from: PaneRect, to: PaneRect, dir: PaneDirection): number | null {
  const eps = 1e-4;
  const fromCx = from.x + from.w / 2;
  const fromCy = from.y + from.h / 2;
  const toCx = to.x + to.w / 2;
  const toCy = to.y + to.h / 2;

  if (dir === "left" || dir === "right") {
    const primary = dir === "right" ? to.x - (from.x + from.w) : from.x - (to.x + to.w);
    if (primary < -eps) return null;
    const overlap = Math.min(from.y + from.h, to.y + to.h) - Math.max(from.y, to.y);
    return primary * 10 + (overlap > eps ? Math.abs(fromCy - toCy) : 100 + Math.abs(fromCy - toCy));
  }
  const primary = dir === "down" ? to.y - (from.y + from.h) : from.y - (to.y + to.h);
  if (primary < -eps) return null;
  const overlap = Math.min(from.x + from.w, to.x + to.w) - Math.max(from.x, to.x);
  return primary * 10 + (overlap > eps ? Math.abs(fromCx - toCx) : 100 + Math.abs(fromCx - toCx));
}

export function focusNeighbor(layout: WorkspaceLayout, dir: PaneDirection): WorkspaceLayout {
  if (layout.zoomedPaneId) return layout;
  const rects: PaneRect[] = [];
  collectRects(layout.root, { x: 0, y: 0, w: 1, h: 1 }, rects);
  const current = rects.find((r) => r.id === layout.focusedPaneId);
  if (!current) return layout;
  let bestId: string | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const cand of rects) {
    if (cand.id === current.id) continue;
    const score = candidateScore(current, cand, dir);
    if (score !== null && score < bestScore) {
      bestScore = score;
      bestId = cand.id;
    }
  }
  return bestId ? focusPane(layout, bestId) : layout;
}

export function pruneDeadBrowserTabs(layout: WorkspaceLayout, liveTabUids: ReadonlySet<string>): WorkspaceLayout {
  const root = mapTree(layout.root, (leaf) => {
    if (leaf.surface.kind !== "browser" || liveTabUids.has(leaf.surface.tabUid)) return leaf;
    return { ...leaf, surface: { kind: "picker" } };
  });
  return root === layout.root ? layout : { ...layout, root };
}

/** Remove all panes showing `surfaceKey` from `layout`, collapsing splits or resetting the last pane to a picker. */
export function removeSurfaceFromLayout(
  layout: WorkspaceLayout | undefined,
  surfaceKey: string,
  fallback?: () => WorkspaceLayout,
): WorkspaceLayout | undefined {
  if (!layout) return layout;
  let next = layout;
  for (
    let match = findPaneBySurfaceKey(next.root, surfaceKey);
    match;
    match = findPaneBySurfaceKey(next.root, surfaceKey)
  ) {
    const closed = closePane(next, match.id);
    if (!closed) return fallback ? fallback() : setPaneSurface(next, match.id, { kind: "picker" });
    next = closed;
  }
  return next;
}

/** Replace a closed browser tab with `nextUid` (if not already open in a sibling pane) or a picker. */
export function replaceClosedBrowserTab(
  layout: WorkspaceLayout,
  closedUid: string,
  nextUid: string | null,
): WorkspaceLayout {
  const canSwapToNext = nextUid !== null && findPaneBySurfaceKey(layout.root, `tab:${nextUid}`) === null;
  const replacement: PaneSurface = canSwapToNext ? { kind: "browser", tabUid: nextUid } : { kind: "picker" };
  const root = mapTree(layout.root, (leaf) =>
    leaf.surface.kind === "browser" && leaf.surface.tabUid === closedUid ? { ...leaf, surface: replacement } : leaf,
  );
  if (root !== layout.root) return { ...layout, root };
  const focused = findPaneById(layout.root, layout.focusedPaneId);
  if (nextUid !== null && focused?.surface.kind === "picker") {
    return syncBrowserTabInLayout(layout, nextUid);
  }
  return layout;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function nonEmpty(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

const SURFACE_PARSERS: Readonly<Record<string, (raw: Record<string, unknown>) => PaneSurface | null>> = {
  browser: (r) => {
    const tabUid = nonEmpty(r.tabUid);
    return tabUid ? { kind: "browser", tabUid } : null;
  },
  agent: (r) => {
    const environmentId = nonEmpty(r.environmentId);
    const threadId = nonEmpty(r.threadId);
    return environmentId && threadId ? { kind: "agent", environmentId, threadId } : null;
  },
  canvas: (r) => {
    const boardId = nonEmpty(r.boardId);
    return boardId ? { kind: "canvas", boardId } : null;
  },
  outliner: (r) => {
    const threadId = nonEmpty(r.threadId);
    return threadId ? { kind: "outliner", threadId } : null;
  },
  terminal: (r) => {
    const environmentId = nonEmpty(r.environmentId);
    const threadId = nonEmpty(r.threadId);
    const terminalId = nonEmpty(r.terminalId);
    if (!environmentId || !threadId || !terminalId) return null;
    const cwd = nonEmpty(r.cwd);
    return { kind: "terminal", environmentId, threadId, terminalId, ...(cwd ? { cwd } : {}) };
  },
  picker: () => ({ kind: "picker" }),
};

function parseSurface(raw: unknown): PaneSurface | null {
  if (!isRecord(raw) || typeof raw.kind !== "string") return null;
  return SURFACE_PARSERS[raw.kind]?.(raw) ?? null;
}

function parseSplitNode(raw: Record<string, unknown>, id: string, depth: number): PaneNode | null {
  const axis = raw.axis === "row" || raw.axis === "col" ? raw.axis : null;
  if (!axis) return null;
  const first = parseNode(raw.first, depth + 1);
  const second = parseNode(raw.second, depth + 1);
  if (!first || !second) return first ?? second;
  const ratio = clampSplitRatio(typeof raw.ratio === "number" ? raw.ratio : DEFAULT_RATIO);
  return { kind: "split", id, axis, ratio, first, second };
}

function parseNode(raw: unknown, depth: number): PaneNode | null {
  if (depth > MAX_TREE_DEPTH || !isRecord(raw)) return null;
  const id = nonEmpty(raw.id);
  if (!id) return null;
  if (raw.kind === "leaf") {
    const surface = parseSurface(raw.surface);
    return surface ? { kind: "leaf", id, surface } : null;
  }
  return raw.kind === "split" ? parseSplitNode(raw, id, depth) : null;
}

export function parseWorkspaceLayout(raw: unknown): WorkspaceLayout | undefined {
  if (!isRecord(raw)) return undefined;
  const root = parseNode(raw.root, 0);
  if (!root) return undefined;
  const focused = typeof raw.focusedPaneId === "string" ? raw.focusedPaneId : "";
  const zoomed = typeof raw.zoomedPaneId === "string" ? raw.zoomedPaneId : null;
  const label = typeof raw.label === "string" ? raw.label : undefined;
  return normalizeLayout(root, focused, zoomed, label);
}
