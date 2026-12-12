import { type EditorState, type Extension, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { getCM, type vimState } from "@replit/codemirror-vim";

type VimCodeMirror = NonNullable<ReturnType<typeof getCM>>;

export type CharFindKey = "f" | "F" | "t" | "T";
export type CharRarityDirection = "forward" | "backward";

/**
 * Jump target quality for a character along the active `f`/`F`/`t`/`T` scan direction:
 * - `unique`: exact `repeat`-th occurrence and the only occurrence at/after that rank (`total === repeat`).
 * - `first`: exact `repeat`-th occurrence (`occ === repeat`, recurs later in the direction).
 * - `second`: next occurrence after the direct target (`occ === repeat + 1`, reachable with `;`).
 * - `common`: skipped by count (`occ < repeat`) or `occ >= repeat + 2` (recessed so rare targets pop).
 */
export type CharRarityTier = "unique" | "first" | "second" | "common";

export interface VimCharRarityOptions {
  /** Vim char-find motions that trigger rarity highlights (defaults to `["f", "F", "t", "T"]`). */
  readonly triggers?: readonly CharFindKey[] | undefined;
}

export interface CharRarityQuery {
  readonly lineText: string;
  readonly lineFrom: number;
  readonly cursorCol: number;
  readonly direction: CharRarityDirection;
  readonly repeat?: number | undefined;
  readonly visibleFrom?: number | undefined;
  readonly visibleTo?: number | undefined;
}

export interface CharRaritySpan {
  readonly from: number;
  readonly to: number;
  readonly tier: CharRarityTier;
}

export interface PendingCharFind {
  readonly head: number;
  readonly direction: CharRarityDirection;
  readonly repeat: number;
}

const DEFAULT_TRIGGERS: readonly CharFindKey[] = ["f", "F", "t", "T"];
const MAX_SCAN_CHARS = 4096;

const TIER_MARKS: Readonly<Record<CharRarityTier, Decoration>> = {
  unique: Decoration.mark({ class: "cm-vim-rarity-unique" }),
  first: Decoration.mark({ class: "cm-vim-rarity-first" }),
  second: Decoration.mark({ class: "cm-vim-rarity-second" }),
  common: Decoration.mark({ class: "cm-vim-rarity-common" }),
};

const isWhitespaceCode = (code: number): boolean => code === 32 || code === 9 || code === 160;
const isHighSurrogate = (code: number): boolean => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number): boolean => code >= 0xdc00 && code <= 0xdfff;

interface CharCounter {
  bump(codePoint: number): number;
  get(codePoint: number): number;
}

function createCharCounter(): CharCounter {
  const ascii = new Uint32Array(128);
  let extra: Map<number, number> | null = null;
  return {
    bump(cp: number): number {
      if (cp < 128) {
        const next = (ascii[cp] ?? 0) + 1;
        ascii[cp] = next;
        return next;
      }
      extra ??= new Map<number, number>();
      const next = (extra.get(cp) ?? 0) + 1;
      extra.set(cp, next);
      return next;
    },
    get(cp: number): number {
      if (cp < 128) return ascii[cp] ?? 0;
      return extra?.get(cp) ?? 0;
    },
  };
}

function resolveSliceBounds(query: CharRarityQuery): readonly [number, number] {
  const { lineText, lineFrom, cursorCol, direction, visibleFrom, visibleTo } = query;
  const clampedCursor = Math.max(0, Math.min(cursorCol, lineText.length));
  if (direction === "forward") {
    const start = clampedCursor + 1;
    const visCap =
      visibleTo !== undefined ? Math.min(lineText.length, Math.max(start, visibleTo - lineFrom)) : lineText.length;
    return [start, Math.min(visCap, start + MAX_SCAN_CHARS)];
  }
  const end = clampedCursor;
  const visFloor = visibleFrom !== undefined ? Math.max(0, Math.min(end, visibleFrom - lineFrom)) : 0;
  return [Math.max(visFloor, end - MAX_SCAN_CHARS), end];
}

interface ScanSlice {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

function readCodePointForward(text: string, pos: number, end: number): readonly [number, number] {
  const code = text.charCodeAt(pos);
  if (isHighSurrogate(code) && pos + 1 < end && isLowSurrogate(text.charCodeAt(pos + 1))) {
    return [text.codePointAt(pos) ?? code, 2];
  }
  return [code, 1];
}

function scanForward(slice: ScanSlice, occ: Uint32Array, counter: CharCounter): void {
  const { text, start, end } = slice;
  for (let pos = start; pos < end; pos++) {
    const code = text.charCodeAt(pos);
    if (isWhitespaceCode(code)) continue;
    const [cp, width] = readCodePointForward(text, pos, end);
    occ[pos - start] = counter.bump(cp);
    if (width === 2) pos++;
  }
}

function scanBackward(slice: ScanSlice, occ: Uint32Array, counter: CharCounter): void {
  const { text, start, end } = slice;
  for (let pos = end - 1; pos >= start; pos--) {
    const code = text.charCodeAt(pos);
    if (isWhitespaceCode(code)) continue;
    if (isLowSurrogate(code) && pos > start && isHighSurrogate(text.charCodeAt(pos - 1))) {
      const cp = text.codePointAt(pos - 1) ?? code;
      occ[pos - 1 - start] = counter.bump(cp);
      pos--;
      continue;
    }
    occ[pos - start] = counter.bump(code);
  }
}

function classifyTier(rank: number, total: number, repeat: number): CharRarityTier {
  if (rank < repeat) return "common";
  if (rank === repeat) return total === repeat ? "unique" : "first";
  if (rank === repeat + 1) return "second";
  return "common";
}

function pushMergedSpan(out: CharRaritySpan[], from: number, to: number, tier: CharRarityTier): void {
  const prev = out.at(-1);
  if (prev?.tier === tier && prev.to === from) {
    out[out.length - 1] = { from: prev.from, to, tier };
    return;
  }
  out.push({ from, to, tier });
}

/**
 * Pure directional rarity scorer for a single logical line.
 * Scans outward from `cursorCol` in `direction`, computes each visible character's occurrence
 * rank and total frequency in the directional slice, and returns coalesced ascending spans.
 */
export function computeCharRaritySpans(query: CharRarityQuery): CharRaritySpan[] {
  const [sliceStart, sliceEnd] = resolveSliceBounds(query);
  const len = sliceEnd - sliceStart;
  if (len <= 0) return [];

  const repeat = Math.max(1, query.repeat ?? 1);
  const occ = new Uint32Array(len);
  const counter = createCharCounter();
  const slice: ScanSlice = { text: query.lineText, start: sliceStart, end: sliceEnd };
  if (query.direction === "forward") scanForward(slice, occ, counter);
  else scanBackward(slice, occ, counter);

  const out: CharRaritySpan[] = [];
  for (let i = 0; i < len; i++) {
    const rank = occ[i] ?? 0;
    if (rank === 0) continue;
    const pos = sliceStart + i;
    const [cp, width] = readCodePointForward(query.lineText, pos, sliceEnd);
    const tier = classifyTier(rank, counter.get(cp), repeat);
    pushMergedSpan(out, query.lineFrom + pos, query.lineFrom + pos + width, tier);
  }
  return out;
}

function visibleLineBounds(
  lineFrom: number,
  lineTo: number,
  visibleRanges?: readonly { readonly from: number; readonly to: number }[],
): { readonly visibleFrom?: number; readonly visibleTo?: number } {
  if (!visibleRanges || visibleRanges.length === 0) return {};
  let minFrom = Number.POSITIVE_INFINITY;
  let maxTo = -1;
  for (const r of visibleRanges) {
    if (r.to < lineFrom || r.from > lineTo) continue;
    if (r.from < minFrom) minFrom = r.from;
    if (r.to > maxTo) maxTo = r.to;
  }
  if (maxTo < 0) return {};
  return { visibleFrom: minFrom, visibleTo: maxTo };
}

function buildDecorations(
  state: EditorState,
  pending: PendingCharFind,
  visibleRanges?: readonly { readonly from: number; readonly to: number }[],
): DecorationSet {
  const head = Math.max(0, Math.min(pending.head, state.doc.length));
  const line = state.doc.lineAt(head);
  const bounds = visibleLineBounds(line.from, line.to, visibleRanges);
  const spans = computeCharRaritySpans({
    lineText: line.text,
    lineFrom: line.from,
    cursorCol: head - line.from,
    direction: pending.direction,
    repeat: pending.repeat,
    ...bounds,
  });
  if (spans.length === 0) return Decoration.none;
  const builder = new RangeSetBuilder<Decoration>();
  for (const span of spans) {
    builder.add(span.from, span.to, TIER_MARKS[span.tier]);
  }
  return builder.finish();
}

function parseRepeatDigits(digits: readonly string[]): number {
  if (digits.length === 0) return 1;
  const parsed = Number.parseInt(digits.join(""), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function visualHeadOffset(state: EditorState, vim: vimState): number {
  const raw = vim.sel.head;
  const lineNum = Math.min(state.doc.lines, Math.max(1, raw.line + 1));
  const line = state.doc.line(lineNum);
  const ch = Math.max(0, Math.min(raw.ch, Math.max(0, line.length - 1)));
  return line.from + ch;
}

function isCharFindKey(key: string): key is CharFindKey {
  return key === "f" || key === "F" || key === "t" || key === "T";
}

function matchPendingTrigger(
  vim: vimState,
  triggers: ReadonlySet<CharFindKey>,
): { readonly key: CharFindKey; readonly inlineDigits: string } | null {
  if (vim.insertMode || vim.exMode || !vim.expectLiteralNext) return null;
  const match = /^(\d*)([fFtT])$/.exec(vim.inputState.keyBuffer.join(""));
  const key = match?.[2];
  if (!key || !isCharFindKey(key) || !triggers.has(key)) return null;
  return { key, inlineDigits: match[1] ?? "" };
}

/**
 * Inspect `@replit/codemirror-vim` state to determine whether the editor is currently
 * awaiting the literal target `<character>` of a directional char-find motion.
 */
export function readPendingCharFind(
  view: EditorView,
  triggers: ReadonlySet<CharFindKey> = new Set(DEFAULT_TRIGGERS),
): PendingCharFind | null {
  const vim = getCM(view)?.state.vim;
  if (!vim) return null;
  const matched = matchPendingTrigger(vim, triggers);
  if (!matched) return null;

  const prefix = parseRepeatDigits(vim.inputState.prefixRepeat);
  const motion = parseRepeatDigits(vim.inputState.motionRepeat);
  const inline = matched.inlineDigits ? parseRepeatDigits([matched.inlineDigits]) : 1;
  const head = vim.visualMode ? visualHeadOffset(view.state, vim) : view.state.selection.main.head;
  return {
    head,
    direction: matched.key === "f" || matched.key === "t" ? "forward" : "backward",
    repeat: Math.max(1, prefix * motion * inline),
  };
}

interface RarityUpdate {
  readonly pending: PendingCharFind | null;
  readonly visibleRanges?: readonly { readonly from: number; readonly to: number }[] | undefined;
}

const setCharRarity = StateEffect.define<RarityUpdate>();

interface RarityState {
  readonly pending: PendingCharFind | null;
  readonly decos: DecorationSet;
}

const EMPTY_RARITY: RarityState = { pending: null, decos: Decoration.none };

function samePending(a: PendingCharFind | null, b: PendingCharFind | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.head === b.head && a.direction === b.direction && a.repeat === b.repeat;
}

const rarityField = StateField.define<RarityState>({
  create: () => EMPTY_RARITY,
  update(prev, tr) {
    let nextEffect: RarityUpdate | undefined;
    for (const effect of tr.effects) {
      if (effect.is(setCharRarity)) nextEffect = effect.value;
    }
    if (nextEffect !== undefined) {
      if (!nextEffect.pending) return EMPTY_RARITY;
      return {
        pending: nextEffect.pending,
        decos: buildDecorations(tr.state, nextEffect.pending, nextEffect.visibleRanges),
      };
    }
    if (!prev.pending) return prev;
    if (tr.docChanged || tr.selection) return EMPTY_RARITY;
    return prev;
  },
  provide: (field) => EditorView.decorations.from(field, (s) => s.decos),
});

/**
 * Light/dark adaptive OKLCH rarity palette.
 * Paint-only rules (no font-weight, horizontal padding, or border width changes) guarantee
 * zero layout shift across proportional and monospace fonts at any zoom level.
 */
const charRarityTheme = EditorView.theme({
  ".cm-vim-rarity-unique, .cm-vim-rarity-unique *": {
    color: "light-dark(oklch(0.42 0.21 255), oklch(0.84 0.14 235))",
  },
  ".cm-vim-rarity-unique": {
    backgroundColor: "light-dark(oklch(0.56 0.19 255 / 0.14), oklch(0.74 0.16 235 / 0.22))",
    boxShadow: "inset 0 -0.11em 0 light-dark(oklch(0.48 0.2 255 / 0.85), oklch(0.8 0.15 235 / 0.9))",
    borderRadius: "0.16em",
  },
  ".cm-vim-rarity-first, .cm-vim-rarity-first *": {
    color: "light-dark(oklch(0.42 0.15 162), oklch(0.8 0.14 162))",
  },
  ".cm-vim-rarity-first": {
    backgroundColor: "light-dark(oklch(0.54 0.14 162 / 0.09), oklch(0.72 0.14 162 / 0.14))",
    borderRadius: "0.16em",
  },
  ".cm-vim-rarity-second, .cm-vim-rarity-second *": {
    color: "light-dark(oklch(0.49 0.16 62), oklch(0.8 0.14 75))",
  },
  ".cm-vim-rarity-common": {
    opacity: "0.5",
  },
});

function createRarityPlugin(triggers: ReadonlySet<CharFindKey>): Extension {
  return ViewPlugin.fromClass(
    class {
      readonly view: EditorView;
      cm: VimCodeMirror | null = null;
      destroyed = false;

      constructor(view: EditorView) {
        this.view = view;
        // invariant-ignore: no-raw-dom-focus-loss -- pure CodeMirror ViewPlugin; mutates no Svelte state
        view.dom.addEventListener("focusout", this.onFocusOut);
        this.attach();
      }

      attach(): void {
        if (this.cm) return;
        const cm = getCM(this.view);
        if (!cm) return;
        this.cm = cm;
        cm.on("vim-keypress", this.onVimKeypress);
        cm.on("vim-command-done", this.onVimClear);
        cm.on("vim-mode-change", this.onVimClear);
      }

      sync(next: PendingCharFind | null): void {
        if (this.destroyed) return;
        const prev = this.view.state.field(rarityField).pending;
        if (samePending(prev, next)) return;
        this.view.dispatch({
          effects: setCharRarity.of(
            next ? { pending: next, visibleRanges: this.view.visibleRanges } : { pending: null },
          ),
        });
      }

      onVimKeypress = (): void => {
        this.sync(readPendingCharFind(this.view, triggers));
      };

      onVimClear = (): void => {
        this.sync(null);
      };

      onFocusOut = (): void => {
        this.sync(null);
      };

      update(_update: ViewUpdate): void {
        if (!this.cm) this.attach();
      }

      destroy(): void {
        this.destroyed = true;
        this.view.dom.removeEventListener("focusout", this.onFocusOut);
        if (!this.cm) return;
        this.cm.off("vim-keypress", this.onVimKeypress);
        this.cm.off("vim-command-done", this.onVimClear);
        this.cm.off("vim-mode-change", this.onVimClear);
        this.cm = null;
      }
    },
  );
}

/**
 * Pluggable CodeMirror 6 extension that highlights directional character rarity along the active
 * line the instant a Vim `f`/`F` (or `t`/`T`) char-find motion awaits its target character.
 */
export function vimCharRarity(options?: VimCharRarityOptions): Extension {
  const triggers = new Set<CharFindKey>(options?.triggers ?? DEFAULT_TRIGGERS);
  return [rarityField, createRarityPlugin(triggers), charRarityTheme];
}
