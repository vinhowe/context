/**
 * Bounded in-memory undo stack and Mod-Z shortcut listener for reversible issue actions.
 */
import type { CopyStatus, Issue, IssueStatus } from "@context/issues/core";

export type UndoKeyInput = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing">;

export type IssueUndoAction =
  | {
      readonly kind: "status";
      readonly issueId: string;
      readonly previousStatus: IssueStatus;
      readonly verifiedCommit?: string | undefined;
      readonly label: string;
    }
  | {
      readonly kind: "edit";
      readonly issueId: string;
      readonly previous: { readonly title: string; readonly body: string; readonly app: string | null };
      readonly label: string;
    }
  | {
      readonly kind: "blocker";
      readonly issueId: string;
      readonly blockerId: string;
      readonly action: "remove" | "add";
      readonly label: string;
    }
  | {
      readonly kind: "copy";
      readonly copyId: string;
      readonly previousStatus: CopyStatus;
      readonly label: string;
    };

export interface IssueUndoStore {
  readonly byId: ReadonlyMap<string, Pick<Issue, "blockedBy">>;
  setStatus(id: string, status: IssueStatus, options?: { note?: string; commit?: string }): Promise<void>;
  edit(id: string, patch: { title?: string; body?: string; app?: string | null }): Promise<void>;
  toggleBlocker(id: string, blockerId: string): Promise<"added" | "removed" | "cycle">;
  saveCopy(copyId: string, status: CopyStatus): Promise<void>;
}

export interface IssueUndoResult {
  readonly message: string;
  readonly focusIssueId?: string | undefined;
  readonly focusCopyId?: string | undefined;
}

const DEFAULT_MAX_UNDO = 50;
const EDITING_SELECTOR = '.cm-editor, input, textarea, select, [contenteditable="true"]';
const BLOCKING_MODAL_SELECTOR = "[data-dev-shield], [data-modal-dialog], [data-form-dialog]";

export class IssueUndoStack {
  readonly #limit: number;
  #entries: IssueUndoAction[] = [];

  constructor(limit = DEFAULT_MAX_UNDO) {
    this.#limit = Math.max(1, limit);
  }

  get size(): number {
    return this.#entries.length;
  }

  peek(): IssueUndoAction | null {
    return this.#entries.at(-1) ?? null;
  }

  push(entry: IssueUndoAction): void {
    this.#entries.push(entry);
    if (this.#entries.length > this.#limit) {
      this.#entries = this.#entries.slice(this.#entries.length - this.#limit);
    }
  }

  pop(): IssueUndoAction | null {
    return this.#entries.pop() ?? null;
  }

  clear(): void {
    this.#entries = [];
  }
}

export const issueUndoStack = new IssueUndoStack();

/** Matches Cmd+Z (macOS) or Ctrl+Z (Linux/Windows) without Shift/Alt/IME. */
export function isUndoShortcut(event: UndoKeyInput): boolean {
  if (event.isComposing || event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== "z") return false;
  return (event.metaKey && !event.ctrlKey) || (event.ctrlKey && !event.metaKey);
}

async function undoBlocker(
  entry: Extract<IssueUndoAction, { readonly kind: "blocker" }>,
  store: IssueUndoStore,
): Promise<void> {
  const hasBlocker = store.byId.get(entry.issueId)?.blockedBy.includes(entry.blockerId) ?? false;
  const needsToggle = (entry.action === "remove" && hasBlocker) || (entry.action === "add" && !hasBlocker);
  if (needsToggle) await store.toggleBlocker(entry.issueId, entry.blockerId);
}

/** Apply an inverse undo entry against the issues store and report status-line feedback. */
export async function applyIssueUndo(entry: IssueUndoAction, store: IssueUndoStore): Promise<IssueUndoResult> {
  if (entry.kind === "status") {
    await store.setStatus(
      entry.issueId,
      entry.previousStatus,
      entry.verifiedCommit ? { commit: entry.verifiedCommit } : undefined,
    );
    return { message: `Undid ${entry.label}`, focusIssueId: entry.issueId };
  }
  if (entry.kind === "edit") {
    await store.edit(entry.issueId, entry.previous);
    return { message: `Undid ${entry.label}`, focusIssueId: entry.issueId };
  }
  if (entry.kind === "blocker") {
    await undoBlocker(entry, store);
    return { message: `Undid ${entry.label}`, focusIssueId: entry.issueId };
  }
  await store.saveCopy(entry.copyId, entry.previousStatus);
  return { message: `Undid ${entry.label}`, focusCopyId: entry.copyId };
}

function targetInInput(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && target.closest(EDITING_SELECTOR) !== null;
}

/** Capture-phase Cmd+Z / Ctrl+Z listener active outside editors, forms, and modal dialogs. */
export function startIssueUndoShortcut(canHandle: () => boolean, onUndo: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.repeat || !isUndoShortcut(event)) return;
    if (targetInInput(event.target) || document.querySelector(BLOCKING_MODAL_SELECTOR) !== null) return;
    if (!canHandle()) return;
    event.preventDefault();
    event.stopPropagation();
    onUndo();
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}
