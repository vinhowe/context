import { copyText } from "@context/dev-review";
import type { CopyStore, SurfacePaletteCommand, SurfacePaletteItem, SurfacePaletteProvider } from "@context/agents";
import type { CanvasPaletteHost, CanvasPaletteSource } from "@context/canvas-web/host";

export interface CanvasPaletteBridgeDeps {
  readonly copyStore: CopyStore;
  readonly openQuickPalette: () => void;
  readonly onOpenBoard: (boardId: string, split?: boolean) => void;
  /** Called when Canvas itself activates a different board (e.g. via Canvas's own board drawer). */
  readonly onCanvasBoardChanged?: (boardId: string) => void;
  readonly getHiddenBoardIds?: () => ReadonlySet<string>;
}

export interface CanvasPaletteBridge {
  readonly host: CanvasPaletteHost;
  readonly provider: SurfacePaletteProvider;
  readonly setActive: (active: boolean) => void;
  readonly selectBoard: (boardId: string) => void;
  readonly getActiveBoardId: () => string | null;
  readonly getBoards: () => readonly { readonly id: string; readonly title: string }[];
}

function mapCanvasCommands(source: CanvasPaletteSource | null, copyStore: CopyStore): SurfacePaletteCommand[] {
  if (!source) return [];
  const out: SurfacePaletteCommand[] = [];
  for (const action of source.getActions("")) {
    if (action.id === "palette.open") continue;
    const title = copyText(copyStore, action.copy_id).text;
    const disabledReason =
      !action.enabled && action.disabled_reason_copy_id
        ? copyText(copyStore, action.disabled_reason_copy_id).text
        : undefined;
    out.push({
      kind: "command",
      key: `canvas:cmd:${action.id}`,
      title,
      surface: "Canvas",
      category: action.category,
      shortcut: action.shortcut ?? undefined,
      keywords: `${action.id} ${action.category} canvas`,
      enabled: action.enabled,
      disabledReason,
      check: action.check ?? null,
      run: () => source.runAction(action.id),
    });
  }
  return out;
}

function mapCanvasBoards(
  source: CanvasPaletteSource | null,
  copyStore: CopyStore,
  active: boolean,
  openBoard: (boardId: string, split?: boolean) => void,
  hiddenBoardIds?: ReadonlySet<string>,
): SurfacePaletteItem[] {
  if (!source || source.isGuest()) return [];
  const activeBoardId = source.getActiveBoardId();
  const badge = copyText(copyStore, "search.board_badge").text;
  return source
    .getBoards()
    .filter((b) => !b.archived && !hiddenBoardIds?.has(b.id))
    .map((board) => ({
      kind: "surface_item" as const,
      key: `canvas:board:${board.id}`,
      title: board.title,
      badge,
      icon: "board" as const,
      isCurrent: active && board.id === activeBoardId,
      keywords: `${board.id} ${board.tags.join(" ")} canvas board`,
      onSplit: () => openBoard(board.id, true),
      run: () => openBoard(board.id),
    }));
}

async function searchCanvasBoards(
  source: CanvasPaletteSource | null,
  copyStore: CopyStore,
  query: string,
  opts: {
    signal: AbortSignal;
    openBoard: (boardId: string, split?: boolean) => void;
    hiddenBoardIds?: ReadonlySet<string>;
  },
): Promise<SurfacePaletteItem[]> {
  if (!source || source.isGuest()) return [];
  const hits = await source.searchWorkspace(query, opts.signal);
  const badge = copyText(copyStore, "search.hit_badge").text;
  return hits
    .filter((hit) => !opts.hiddenBoardIds?.has(hit.board_id))
    .map((hit) => ({
      kind: "surface_item" as const,
      key: `canvas:hit:${hit.board_id}`,
      title: hit.board_title,
      subtitle: hit.snippet ?? undefined,
      badge,
      icon: "match" as const,
      keywords: `canvas board ${hit.board_id}`,
      onSplit: () => opts.openBoard(hit.board_id, true),
      run: () => opts.openBoard(hit.board_id),
    }));
}

/** Bridge `@context/canvas-web`'s live Rust actions, boards, and FTS5 search into Context's unified Cmd+K switcher. */
export function createCanvasPaletteBridge(deps: CanvasPaletteBridgeDeps): CanvasPaletteBridge {
  let source: CanvasPaletteSource | null = null;
  let active = false;
  let pendingBoardId: string | null = null;
  let lastRequestedBoardId: string | null = null;

  const selectBoard = (boardId: string): void => {
    lastRequestedBoardId = boardId;
    if (source) {
      pendingBoardId = null;
      source.selectBoard(boardId);
    } else {
      pendingBoardId = boardId;
    }
  };

  const openBoard = (boardId: string, split = false): void => {
    deps.onOpenBoard(boardId, split);
    selectBoard(boardId);
  };

  return {
    host: {
      openPalette: deps.openQuickPalette,
      registerSource: (next) => {
        source = next;
        if (next && pendingBoardId) {
          const target = pendingBoardId;
          pendingBoardId = null;
          if (next.getActiveBoardId() !== target) next.selectBoard(target);
        }
      },
      onBoardChange: (boardId) => {
        // Ignore echoes of our own host-initiated selectBoard or initial boot while a host board is pending.
        if (pendingBoardId && boardId !== pendingBoardId) return;
        if (boardId === lastRequestedBoardId) return;
        lastRequestedBoardId = boardId;
        deps.onCanvasBoardChanged?.(boardId);
      },
    },
    provider: {
      id: "canvas",
      label: "Canvas",
      isActive: () => active && source !== null,
      getCommands: () => mapCanvasCommands(source, deps.copyStore),
      getItems: () => mapCanvasBoards(source, deps.copyStore, active, openBoard, deps.getHiddenBoardIds?.()),
      search: (query, signal) =>
        searchCanvasBoards(source, deps.copyStore, query, {
          signal,
          openBoard,
          hiddenBoardIds: deps.getHiddenBoardIds?.(),
        }),
    },
    setActive: (next) => {
      active = next;
    },
    selectBoard,
    getActiveBoardId: () => source?.getActiveBoardId() ?? null,
    getBoards: () =>
      source && !source.isGuest()
        ? source
            .getBoards()
            .filter((b) => !b.archived)
            .map((b) => ({ id: b.id, title: b.title }))
        : [],
  };
}
