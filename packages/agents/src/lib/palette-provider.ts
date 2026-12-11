// Generic surface command & item provider contract for Context's unified Cmd+T palette.
import { fuzzyMatch } from "@context/ui/keys";

export interface PaletteCheckState {
  readonly kind: "checkbox" | "radio";
  readonly checked: boolean;
  readonly mixed?: boolean | undefined;
}

export interface SurfacePaletteCommand {
  readonly kind: "command";
  readonly key: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly surface: string;
  readonly category?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly keywords?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly disabledReason?: string | undefined;
  readonly check?: PaletteCheckState | null | undefined;
  readonly onSplit?: (() => void) | undefined;
  readonly run: () => void;
}

export interface PaletteDestination {
  readonly label: string;
  readonly dotClass?: string | undefined;
  readonly isCustom?: boolean | undefined;
}

export interface PaletteDestinationHost {
  readonly getCurrent: () => PaletteDestination | null;
  readonly clear: () => void;
  readonly restore: () => void;
  readonly reset: () => void;
  readonly onAltEnter?:
    ((query: string, kind: "unassigned" | "new-task", selectedItem: ExternalQuickItem | null) => boolean) | undefined;
}

export interface SurfacePaletteItem {
  readonly kind: "surface_item";
  readonly key: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly badge?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly icon?: "board" | "match" | "globe" | "task" | "thread" | "plus" | "search" | "terminal" | undefined;
  readonly dotClass?: string | undefined;
  readonly priority?: "pin-top" | "fallback" | undefined;
  readonly usesDestination?: boolean | undefined;
  readonly isCurrent?: boolean | undefined;
  readonly keywords?: string | undefined;
  readonly onLockDestination?: (() => void) | undefined;
  readonly onSplit?: (() => void) | undefined;
  readonly run: () => void;
}

export interface SurfacePaletteProvider {
  readonly id: string;
  readonly label: string;
  readonly isActive: () => boolean;
  readonly getCommands?: ((query: string) => readonly SurfacePaletteCommand[]) | undefined;
  readonly getItems?: (() => readonly SurfacePaletteItem[]) | undefined;
  readonly getQueryItems?: ((query: string) => readonly SurfacePaletteItem[]) | undefined;
  readonly search?: ((query: string, signal: AbortSignal) => Promise<readonly SurfacePaletteItem[]>) | undefined;
}

export type ExternalQuickItem = SurfacePaletteCommand | SurfacePaletteItem;

export interface ScoredExternalItem {
  readonly item: ExternalQuickItem;
  readonly score: number;
  readonly positions: readonly number[];
  readonly section: "commands" | "boards";
}

const MAX_BROWSE_COMMANDS = 10;
const MAX_BROWSE_ITEMS = 6;

/** Collect active-surface commands and cross-surface navigable items for browse or search. */
function collectProviderEntries(
  providers: readonly SurfacePaletteProvider[],
  query: string,
): { commands: SurfacePaletteCommand[]; items: SurfacePaletteItem[] } {
  const commands: SurfacePaletteCommand[] = [];
  const items: SurfacePaletteItem[] = [];
  for (const provider of providers) {
    if (provider.isActive() && provider.getCommands) {
      commands.push(...provider.getCommands(query));
    }
    if (provider.getItems) {
      items.push(...provider.getItems());
    }
  }
  return { commands, items };
}

/** Browse-mode rows contributed by surface providers (active commands first, then navigable boards/items). */
export function browseProviderRows(providers: readonly SurfacePaletteProvider[]): {
  commands: ScoredExternalItem[];
  items: ScoredExternalItem[];
} {
  const { commands, items } = collectProviderEntries(providers, "");
  const orderedCommands = [...commands].sort((a, b) => Number(b.enabled !== false) - Number(a.enabled !== false));
  return {
    commands: orderedCommands.slice(0, MAX_BROWSE_COMMANDS).map((item) => ({
      item,
      score: 0,
      positions: [],
      section: "commands",
    })),
    items: items.slice(0, MAX_BROWSE_ITEMS).map((item) => ({
      item,
      score: 0,
      positions: [],
      section: "boards",
    })),
  };
}

function scoreCommand(item: SurfacePaletteCommand, query: string): ScoredExternalItem | null {
  const titleMatch = fuzzyMatch(item.title, query);
  const meta = `${item.title} ${item.subtitle ?? ""} ${item.category ?? ""} ${item.surface} ${item.keywords ?? ""}`;
  const base = titleMatch ?? fuzzyMatch(meta, query);
  if (!base) return null;
  const bonus = item.enabled === false ? -3 : 1.2;
  return {
    item,
    score: base.score + bonus,
    positions: titleMatch ? titleMatch.positions : [],
    section: "commands",
  };
}

function surfaceItemMeta(item: SurfacePaletteItem): string {
  return [item.title, item.subtitle, item.badge, item.keywords].filter(Boolean).join(" ");
}

function scoreSurfaceItem(
  item: SurfacePaletteItem,
  query: string,
  fromAsyncSearch: boolean,
): ScoredExternalItem | null {
  const titleMatch = fuzzyMatch(item.title, query);
  const base = titleMatch ?? fuzzyMatch(surfaceItemMeta(item), query);
  if (!base && !fromAsyncSearch) return null;
  const penalty = fromAsyncSearch && !titleMatch ? -2.5 : 0;
  const currentBonus = item.isCurrent ? 0.25 : 0;
  return {
    item,
    score: (base ? base.score + penalty : 0.1) + currentBonus,
    positions: titleMatch ? titleMatch.positions : [],
    section: "boards",
  };
}

const PIN_TOP_SCORE = 10_000;
const FALLBACK_SCORE = -10_000;

function scoreQueryItem(item: SurfacePaletteItem, index: number): ScoredExternalItem {
  const score =
    item.priority === "pin-top"
      ? PIN_TOP_SCORE - index
      : item.priority === "fallback"
        ? FALLBACK_SCORE - index
        : 0.5 - index * 0.01;
  return { item, score, positions: [], section: "boards" };
}

function collectQueryItems(providers: readonly SurfacePaletteProvider[], query: string): SurfacePaletteItem[] {
  const out: SurfacePaletteItem[] = [];
  for (const provider of providers) {
    if (provider.getQueryItems) out.push(...provider.getQueryItems(query));
  }
  return out;
}

/** Fuzzy-score provider commands, navigable items, synchronous query items, and async search hits. */
export function scoreProviderEntries(
  providers: readonly SurfacePaletteProvider[],
  query: string,
  asyncHits: readonly SurfacePaletteItem[],
): ScoredExternalItem[] {
  const { commands, items } = collectProviderEntries(providers, query);
  const queryItems = collectQueryItems(providers, query);
  const out: ScoredExternalItem[] = [];
  const seen = new Set<string>();
  const pushScored = (hit: ScoredExternalItem | null) => {
    if (!hit || seen.has(hit.item.key)) return;
    seen.add(hit.item.key);
    out.push(hit);
  };
  queryItems.forEach((item, idx) => {
    if (item.priority === "pin-top" || item.priority === "fallback") pushScored(scoreQueryItem(item, idx));
    else pushScored(scoreSurfaceItem(item, query, false));
  });
  for (const cmd of commands) pushScored(scoreCommand(cmd, query));
  for (const item of items) pushScored(scoreSurfaceItem(item, query, false));
  for (const item of asyncHits) pushScored(scoreSurfaceItem(item, query, true));
  return out;
}

/** Run all provider async search callbacks in parallel, ignoring aborted or failed requests. */
export async function runProviderSearch(
  providers: readonly SurfacePaletteProvider[],
  query: string,
  signal: AbortSignal,
): Promise<SurfacePaletteItem[]> {
  const tasks = providers
    .filter((p): p is SurfacePaletteProvider & { search: NonNullable<SurfacePaletteProvider["search"]> } =>
      Boolean(p.search),
    )
    .map((p) => p.search(query, signal).catch(() => [] as readonly SurfacePaletteItem[]));
  if (tasks.length === 0) return [];
  const batches = await Promise.all(tasks);
  if (signal.aborted) return [];
  const seen = new Set<string>();
  const out: SurfacePaletteItem[] = [];
  for (const batch of batches) {
    for (const item of batch) {
      if (!seen.has(item.key)) {
        seen.add(item.key);
        out.push(item);
      }
    }
  }
  return out;
}

export interface HighlightRun {
  readonly text: string;
  readonly hit: boolean;
  readonly draft?: boolean;
}

/** Split `text` into contiguous matched/unmatched (and optional draft-copy) runs for fuzzy-highlight rendering. */
export function highlightRuns(text: string, positions: readonly number[], draft?: readonly boolean[]): HighlightRun[] {
  if (positions.length === 0 && !draft) return [{ text, hit: false }];
  const marked = new Set(positions);
  const out: { text: string; hit: boolean; draft?: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    const hit = marked.has(i);
    const isDraft = draft ? (draft[i] ?? false) : undefined;
    const last = out.at(-1);
    if (last?.hit === hit && last.draft === isDraft) last.text += ch;
    else out.push(isDraft === undefined ? { text: ch, hit } : { text: ch, hit, draft: isDraft });
  }
  return out;
}

export type DestinationShortcutKind = "clear" | "lock" | "unassigned" | "new-task";

function isLockKey(event: KeyboardEvent, caretAtEnd: boolean): boolean {
  const plainRight = event.key === "ArrowRight" && caretAtEnd && !event.metaKey && !event.ctrlKey && !event.altKey;
  const ctrlL = event.ctrlKey && !event.metaKey && !event.altKey && event.key.toLowerCase() === "l";
  return plainRight || ctrlL;
}

function matchAltEnter(event: KeyboardEvent): "unassigned" | "new-task" | null {
  if (event.key !== "Enter" || event.repeat) return null;
  if (event.shiftKey) return "unassigned";
  return event.metaKey || event.ctrlKey ? "new-task" : null;
}

/** Match destination-pill insert-mode shortcuts (1-Backspace clear, Right/Ctrl+L lock, Shift/Cmd+Enter). */
export function matchDestinationShortcut(
  event: KeyboardEvent,
  opts: { readonly emptyQuery: boolean; readonly caretAtEnd: boolean; readonly canLock: boolean },
): DestinationShortcutKind | null {
  if (event.key === "Backspace" && opts.emptyQuery && !event.metaKey && !event.ctrlKey && !event.altKey) {
    return "clear";
  }
  if (opts.canLock && isLockKey(event, opts.caretAtEnd)) return "lock";
  return matchAltEnter(event);
}

/** Debounced provider search lifecycle returning a cleanup function for Svelte `$effect`. */
export function scheduleProviderSearch(
  providers: readonly SurfacePaletteProvider[],
  rawQuery: string,
  onHits: (hits: SurfacePaletteItem[]) => void,
): () => void {
  const trimmed = rawQuery.trim();
  if (!trimmed || !providers.some((p) => p.search)) {
    onHits([]);
    return () => undefined;
  }
  const ac = new AbortController();
  const timer = window.setTimeout(() => {
    void runProviderSearch(providers, trimmed, ac.signal).then((hits) => {
      if (!ac.signal.aborted) onHits(hits);
    });
  }, 150);
  return () => {
    window.clearTimeout(timer);
    ac.abort();
  };
}
