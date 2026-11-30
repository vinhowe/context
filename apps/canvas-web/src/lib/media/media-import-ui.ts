export type MediaNoticeId = "media.import_unsupported" | "media.import_too_large" | "media.import_failed";

export interface PdfRangePromptState {
  fileName: string;
  pageCount: number;
}

export interface MediaImportUiState {
  noticeCopyId: MediaNoticeId | null;
  pdfPrompt: PdfRangePromptState | null;
}

const DEFAULT_NOTICE_MS = 5_000;

let state: MediaImportUiState = { noticeCopyId: null, pdfPrompt: null };
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingResolve: ((pages: number[] | null) => void) | null = null;
const listeners = new Set<(next: MediaImportUiState) => void>();

function notify(): void {
  const snapshot: MediaImportUiState = { ...state };
  for (const listener of listeners) {
    listener(snapshot);
  }
}

function clearNoticeTimer(): void {
  if (noticeTimer !== null) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
}

function resolvePendingPrompt(pages: number[] | null): void {
  const resolve = pendingResolve;
  pendingResolve = null;
  if (resolve) resolve(pages);
}

/** Subscribe to media import notices and PDF range prompt state; invokes immediately with current state. */
export function subscribeMediaImportUi(listener: (next: MediaImportUiState) => void): () => void {
  listeners.add(listener);
  listener({ ...state });
  return () => {
    listeners.delete(listener);
  };
}

/** Display a transient media import error notice (`role="status"`), auto-dismissed after `durationMs`. */
export function showMediaNotice(copyId: MediaNoticeId, durationMs = DEFAULT_NOTICE_MS): void {
  clearNoticeTimer();
  state = { ...state, noticeCopyId: copyId };
  notify();
  if (durationMs > 0) {
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      if (state.noticeCopyId === copyId) {
        state = { ...state, noticeCopyId: null };
        notify();
      }
    }, durationMs);
  }
}

/** Dismiss any currently visible media import notice immediately. */
export function dismissMediaNotice(): void {
  clearNoticeTimer();
  if (state.noticeCopyId === null) return;
  state = { ...state, noticeCopyId: null };
  notify();
}

/** Open the `>10`-page PDF range dialog, resolving any previously open prompt with `null`. */
export function promptPdfRange(prompt: PdfRangePromptState): Promise<number[] | null> {
  resolvePendingPrompt(null);
  return new Promise((resolve) => {
    pendingResolve = resolve;
    state = { ...state, pdfPrompt: prompt };
    notify();
  });
}

/** Confirm the active PDF range prompt with 0-based page indices. */
export function confirmPdfRange(pages: number[]): void {
  state = { ...state, pdfPrompt: null };
  notify();
  resolvePendingPrompt(pages);
}

/** Cancel the active PDF range prompt (`null` resolution). */
export function cancelPdfRange(): void {
  state = { ...state, pdfPrompt: null };
  notify();
  resolvePendingPrompt(null);
}

/** Clear timers, cancel any pending PDF range prompt (`null`), and reset UI state. */
export function resetMediaImportUi(): void {
  clearNoticeTimer();
  const hadState = state.noticeCopyId !== null || state.pdfPrompt !== null;
  state = { noticeCopyId: null, pdfPrompt: null };
  resolvePendingPrompt(null);
  if (hadState) notify();
}
