/**
 * Generic CM6 cursor-query autocomplete controller, viewport-aware popup positioning,
 * and shared `#` issue-reference popup + live-preview helper.
 */
import type { Extension } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { Issue } from "@context/issues/core";

import type { TextEdit } from "./issueAttachments";
import { mentionKeyAction, type MentionKeyAction } from "./issueCommit";
import { openIssueRef } from "./issues-actions";
import { createIssueRefLiveExtension, refreshIssueRefs } from "./issueRefLive";
import {
  ISSUE_REF_PREFIX_RE,
  buildIssueRefCandidates,
  findActiveIssueRefQuery,
  issueRefReplacement,
} from "./issueRefs";
import { issuesStore } from "./issues.svelte";

export interface ActiveCursorQuery {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

export interface PopupAnchorCoords {
  readonly left: number;
  readonly top: number;
  readonly bottom?: number | undefined;
  readonly above: boolean;
}

interface PopupSize {
  readonly width: number;
  readonly maxHeight: number;
}

/** Anchor coordinates for a CM6 popup inside `wrapEl`, flipping above when near viewport bottom. */
function popupAnchorCoords(
  view: EditorView | undefined,
  wrapEl: HTMLElement | undefined,
  from: number,
  size: PopupSize = { width: 320, maxHeight: 260 },
): PopupAnchorCoords | null {
  const coords = view?.coordsAtPos(from);
  if (!coords || !wrapEl) return null;
  const rect = wrapEl.getBoundingClientRect();
  const left = Math.max(0, Math.min(Math.round(coords.left - rect.left), Math.max(0, rect.width - size.width)));
  const spaceBelow = typeof window === "undefined" ? size.maxHeight : window.innerHeight - coords.bottom;
  const above = spaceBelow < size.maxHeight && coords.top > spaceBelow;
  if (above) {
    return { left, top: 0, bottom: Math.max(0, Math.round(rect.bottom - coords.top) + 4), above: true };
  }
  return { left, top: Math.max(24, Math.round(coords.bottom - rect.top)), above: false };
}

/** CM6 update listener that runs `finder` at the collapsed primary cursor whenever the editor updates. */
function createCursorQueryExtension<Q>(
  finder: (text: string, head: number) => Q | null,
  onQuery: (query: Q | null) => void,
): Extension {
  return EditorView.updateListener.of((update) => {
    if (!update.docChanged && !update.selectionSet && !update.focusChanged) return;
    if (!update.view.hasFocus) {
      onQuery(null);
      return;
    }
    const sel = update.state.selection.main;
    if (!sel.empty) {
      onQuery(null);
      return;
    }
    onQuery(finder(update.state.doc.toString(), sel.head));
  });
}

/** Dispatch a replacement edit onto a CM6 EditorView and sync the updated document string. */
export function dispatchTextEdit(view: EditorView, edit: TextEdit, onChange: (next: string) => void): void {
  view.dispatch({
    changes: { from: edit.from, to: edit.to, insert: edit.insert },
    selection: { anchor: edit.anchor },
  });
  onChange(view.state.doc.toString());
  view.focus();
}

export interface EditorPopupOptions<T> {
  readonly finder: (text: string, head: number) => ActiveCursorQuery | null;
  readonly getView: () => EditorView | undefined;
  readonly getWrap: () => HTMLElement | undefined;
  readonly getCandidates: (query: string, active: ActiveCursorQuery) => readonly T[];
  readonly onPick: (item: T, active: ActiveCursorQuery, doc: string) => void;
  readonly isEnabled?: () => boolean;
  readonly showWhenEmpty?: (active: ActiveCursorQuery) => boolean;
  readonly size?: PopupSize;
  readonly aboveDefault?: boolean;
}

export class EditorPopupController<T> {
  #query = $state<ActiveCursorQuery | null>(null);
  #dismissedFrom = $state<number | null>(null);
  index = $state(0);
  position = $state<PopupAnchorCoords>({ left: 0, top: 28, above: false });

  readonly #opts: EditorPopupOptions<T>;
  readonly extension: Extension;

  constructor(opts: EditorPopupOptions<T>) {
    this.#opts = opts;
    if (opts.aboveDefault) this.position = { left: 0, top: 28, above: true };
    this.extension = createCursorQueryExtension(opts.finder, (next) => this.#handleQuery(next));
  }

  get active(): ActiveCursorQuery | null {
    if (this.#opts.isEnabled && !this.#opts.isEnabled()) return null;
    return this.#query && this.#query.from !== this.#dismissedFrom ? this.#query : null;
  }

  get candidates(): readonly T[] {
    const active = this.active;
    return active ? this.#opts.getCandidates(active.query, active) : [];
  }

  get isOpen(): boolean {
    const active = this.active;
    return active !== null && (this.candidates.length > 0 || this.#opts.showWhenEmpty?.(active) === true);
  }

  clear(): void {
    this.#query = this.#dismissedFrom = null;
  }

  pick(item: T): void {
    const active = this.active;
    this.clear();
    if (!active) return;
    const view = this.#opts.getView();
    this.#opts.onPick(item, active, view ? view.state.doc.toString() : "");
  }

  applyKey(action: MentionKeyAction): void {
    if (action === "dismiss") {
      if (this.active) this.#dismissedFrom = this.active.from;
      return;
    }
    const list = this.candidates;
    if (list.length === 0) return;
    if (action === "next") this.index = (this.index + 1) % list.length;
    else if (action === "prev") this.index = (this.index - 1 + list.length) % list.length;
    else if (action === "pick") {
      const clamped = Math.min(this.index, list.length - 1);
      const picked = list[clamped] ?? list[0];
      if (picked) this.pick(picked);
    }
  }

  #handleQuery(next: ActiveCursorQuery | null): void {
    if (!next) {
      this.clear();
      return;
    }
    if (this.#dismissedFrom !== null && next.from !== this.#dismissedFrom) this.#dismissedFrom = null;
    if (next.query !== this.#query?.query || next.from !== this.#query.from) this.index = 0;
    this.#query = next;
    const coords = popupAnchorCoords(this.#opts.getView(), this.#opts.getWrap(), next.from, this.#opts.size);
    if (coords) this.position = coords;
  }
}

/** Attach a capture-phase keydown handler on `wrapEl` routing navigation keys to the first open popup. */
export function attachPopupKeydown(
  wrapEl: HTMLElement | undefined,
  popups: readonly {
    readonly isOpen: boolean;
    readonly candidates: readonly unknown[];
    applyKey(action: MentionKeyAction): void;
  }[],
): (() => void) | undefined {
  if (!wrapEl) return undefined;
  const onKeyDown = (event: KeyboardEvent): void => {
    const open = popups.find((p) => p.isOpen);
    if (!open) return;
    const action = mentionKeyAction(event);
    if (action === "pass") return;
    if (open.candidates.length === 0 && action !== "dismiss") return;
    event.preventDefault();
    event.stopPropagation();
    open.applyKey(action);
  };
  wrapEl.addEventListener("keydown", onKeyDown, true);
  return () => wrapEl.removeEventListener("keydown", onKeyDown, true);
}

export interface IssueRefPopupOptions {
  readonly getView: () => EditorView | undefined;
  readonly getWrap: () => HTMLElement | undefined;
  readonly getCurrentIssueId?: () => string | null;
  readonly applyEdit: (edit: TextEdit) => void;
  readonly aboveDefault?: boolean;
}

/** Create an `#` issue-reference popup controller paired with its live-preview CM6 extension and sync helper. */
export function createIssueRefPopup(opts: IssueRefPopupOptions) {
  const popup = new EditorPopupController<Issue>({
    finder: findActiveIssueRefQuery,
    getView: opts.getView,
    getWrap: opts.getWrap,
    getCandidates: (query) => buildIssueRefCandidates(issuesStore.byId, opts.getCurrentIssueId?.() ?? null, query),
    onPick: (issue, active, doc) => opts.applyEdit(issueRefReplacement(doc, active, issue.id)),
    ...(opts.aboveDefault !== undefined ? { aboveDefault: opts.aboveDefault } : {}),
  });
  const extensions: readonly Extension[] = [
    popup.extension,
    createIssueRefLiveExtension({
      resolveIssue: (id) => issuesStore.byId.get(id),
      onNavigate: openIssueRef,
    }),
  ];
  const syncLive = (): void => {
    const count = issuesStore.ops.length;
    const view = opts.getView();
    if (count >= 0 && view && ISSUE_REF_PREFIX_RE.test(view.state.doc.toString())) {
      view.dispatch({ effects: refreshIssueRefs.of(undefined) });
    }
  };
  return { popup, extensions, syncLive };
}
