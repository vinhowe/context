// Serializable projection contract for hosting QuickSwitcher in an external overlay WebContentsView
// while keeping ranking, provider queries, destination state, and command execution in the shell.
import type { QuickItem, QuickSection } from "./switcher";
import type { QuickVimMode } from "./quickVim";

export type SerializedQuickItem =
  | Extract<QuickItem, { readonly kind: "thread" | "issue" | "action" }>
  | Omit<Extract<QuickItem, { readonly kind: "surface_item" }>, "run" | "onSplit" | "onLockDestination">
  | Omit<Extract<QuickItem, { readonly kind: "command" }>, "run" | "onSplit">;

export interface QuickSwitcherOverlayRow {
  readonly section: QuickSection;
  readonly key: string;
  readonly positions: readonly number[];
  readonly disabled: boolean;
  readonly item: SerializedQuickItem;
}

export interface QuickSwitcherOverlayDestination {
  readonly hasHost: boolean;
  readonly current: {
    readonly label: string;
    readonly dotClass?: string;
    readonly isCustom?: boolean;
  } | null;
  readonly relevant: boolean;
}

export interface QuickSwitcherFocusRequest {
  readonly seq: number;
  readonly target: "input" | "dialog";
  readonly caret?: "start" | "end";
}

export interface QuickSwitcherOverlaySnapshot {
  readonly query: string;
  readonly querySeq: number;
  readonly vimMode: QuickVimMode;
  readonly pendingText: string;
  readonly selected: number;
  readonly grouped: boolean;
  readonly currentKey: string | null;
  readonly destination: QuickSwitcherOverlayDestination;
  readonly rows: readonly QuickSwitcherOverlayRow[];
  readonly focusRequest: QuickSwitcherFocusRequest;
}

export interface QuickSwitcherOverlayKey {
  readonly key: string;
  readonly code: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly repeat: boolean;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
}

export type QuickSwitcherOverlayEvent =
  | { readonly type: "input"; readonly value: string }
  | { readonly type: "input-focus" }
  | { readonly type: "keydown"; readonly key: QuickSwitcherOverlayKey }
  | { readonly type: "hover"; readonly index: number }
  | { readonly type: "choose"; readonly index: number; readonly split: boolean }
  | { readonly type: "clear-query" }
  | { readonly type: "clear-destination" }
  | { readonly type: "restore-destination" }
  | { readonly type: "close" };

export interface QuickSwitcherOverlayBridge {
  update(snapshot: QuickSwitcherOverlaySnapshot | null): void;
  onEvent(handler: (event: QuickSwitcherOverlayEvent) => void): () => void;
}

export function serializeQuickItem(item: QuickItem): SerializedQuickItem {
  if (item.kind === "surface_item") {
    const { run: _run, onSplit: _split, onLockDestination: _lock, ...rest } = item;
    return rest;
  }
  if (item.kind === "command") {
    const { run: _run, onSplit: _split, ...rest } = item;
    return rest;
  }
  return item;
}
