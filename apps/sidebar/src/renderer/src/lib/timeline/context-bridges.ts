// Host bridges connecting the Context window shell to Canvas live frames, hub HTTP URLs, and outliner links.
import type { CanvasHostConfig, LiveAppFrameBridge } from "@context/canvas-web/host";
import type { BuildInfo } from "$shared/ipc";
import type { Id } from "$shared/model";
import type { CanvasPaletteBridge } from "../canvas-palette-provider";
import { isAddressable } from "../outlinepath";
import { plainTitleOf, UNMASKED } from "../refchips";
import type { store as OutlinerStore } from "../store.svelte";
import { matchMultiplexKey, type PaneCommand } from "./multiplex-keys";
import type { OutlinerThreadOption } from "./types";

export function attachContextWindowListeners(opts: {
  readonly isMac: boolean;
  readonly isOverlayOpen: () => boolean;
  readonly onPaneCommand: (cmd: PaneCommand) => void;
  readonly onResize: () => void;
}): () => void {
  const onKeydown = (event: KeyboardEvent): void => {
    if (opts.isOverlayOpen()) return;
    const cmd = matchMultiplexKey(event, opts.isMac);
    if (!cmd) return;
    event.preventDefault();
    event.stopPropagation();
    opts.onPaneCommand(cmd);
  };
  window.addEventListener("resize", opts.onResize);
  window.addEventListener("keydown", onKeydown, true);
  return () => {
    window.removeEventListener("resize", opts.onResize);
    window.removeEventListener("keydown", onKeydown, true);
  };
}

function parseEntryMs(raw: string): number {
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

function updatedAtMsOf(
  model: typeof OutlinerStore.model,
  entry: { readonly createdAt: string; readonly members: Iterable<Id> },
): number {
  let updatedAtMs = parseEntryMs(entry.createdAt);
  for (const memberId of entry.members) {
    const member = model.entries.get(memberId);
    if (!member) continue;
    const ms = parseEntryMs(member.createdAt);
    if (ms > updatedAtMs) updatedAtMs = ms;
  }
  return updatedAtMs;
}

export function listVisibleOutlinerThreads(
  outlinerStore: typeof OutlinerStore,
  unlockedRoots?: readonly Id[],
): readonly OutlinerThreadOption[] {
  if (!outlinerStore.ready) return [];
  const { model } = outlinerStore;
  const hidden = model.privacy.scope(model);
  const unlocked = unlockedRoots?.length ? model.privacy.scopeOf(model, unlockedRoots) : null;
  const activeMask = unlocked?.size ? new Set([...hidden].filter((id) => !unlocked.has(id))) : hidden;
  return model
    .threads()
    .filter((t) => !activeMask.has(t.id) && t.state !== "resolved" && isAddressable(model, t))
    .map((t) => ({ id: t.id, title: plainTitleOf(model, t, activeMask), updatedAtMs: updatedAtMsOf(model, t) }));
}

/** Hidden private outliner threads, surfaced only on exact full-name match (`exactOnly`). */
export function listHiddenOutlinerThreads(
  outlinerStore: typeof OutlinerStore,
  unlockedRoots?: readonly Id[],
): readonly OutlinerThreadOption[] {
  if (!outlinerStore.ready) return [];
  const { model } = outlinerStore;
  const hidden = model.privacy.scope(model);
  if (hidden.size === 0) return [];
  const unlocked = unlockedRoots?.length ? model.privacy.scopeOf(model, unlockedRoots) : null;
  return model
    .threads()
    .filter((t) => hidden.has(t.id) && !unlocked?.has(t.id) && t.state !== "resolved" && isAddressable(model, t))
    .map((t) => ({ id: t.id, title: plainTitleOf(model, t, UNMASKED), updatedAtMs: updatedAtMsOf(model, t) }));
}

export function mergePendingUpdate(
  prev: BuildInfo | null,
  pending: {
    readonly commit?: string;
    readonly sha: string;
    readonly subject?: string;
    readonly builtAt?: string;
  } | null,
): BuildInfo {
  return {
    runningSha: prev?.runningSha ?? null,
    stagedSha: pending ? (pending.commit ?? pending.sha) : null,
    ...(pending ? { subject: pending.subject, builtAt: pending.builtAt } : {}),
  };
}

export function httpBaseFromHub(hub: string | null): string {
  return hub
    ? hub
        .replace(/^ws/i, "http")
        .replace(/\/sync\/?$/i, "")
        .replace(/\/+$/, "")
    : "http://127.0.0.1:9330";
}

export function createLiveFramesBridge(): LiveAppFrameBridge {
  return {
    syncFrames: (specs) => window.sidebar.canvasFramesSync([...specs]),
    onFrameVideo: (cb) => window.sidebar.onCanvasFrameVideo(cb),
    onFrameStatus: (cb) => window.sidebar.onCanvasFrameStatus(cb),
    sendInput: (frameId, event) => window.sidebar.canvasFramesInput(frameId, event),
    reload: (frameId) => window.sidebar.canvasFramesReload(frameId),
    captureSnapshot: (frameId) => window.sidebar.canvasFramesSnapshot(frameId),
    inspectDesign: (frameId) => window.sidebar.canvasFramesInspect(frameId),
    disposeAll: () => window.sidebar.canvasFramesDispose(),
  };
}

export function createCanvasHostConfig(opts: {
  readonly canvasServer: string | null;
  readonly boardId?: string;
  readonly liveFrames: LiveAppFrameBridge;
  readonly paletteHost: CanvasPaletteBridge["host"];
}): CanvasHostConfig {
  return {
    apiBaseUrl: "/canvas-proxy",
    ...(opts.canvasServer ? { wsBaseUrl: opts.canvasServer.replace(/^http/i, "ws") } : {}),
    fontsBaseUrl: "/assets/fonts",
    fallbackFontsBaseUrl: "/assets/fallback-fonts",
    syncUrl: false,
    ...(opts.boardId ? { initialBoardId: opts.boardId } : {}),
    embedded: true,
    liveFrames: opts.liveFrames,
    paletteHost: opts.paletteHost,
  };
}

export function linkEntryToAgentThread(entryId: Id, environmentId: string, threadId: string): void {
  void Promise.all([import("../store.svelte"), import("../actions")])
    .then(async ([{ store }, { linkAgent }]) => {
      await store.init();
      await linkAgent(entryId, { environmentId, threadId });
    })
    .catch(() => undefined);
}
