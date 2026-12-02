import { captureWithoutOverlays, formatPinsForAgent } from "./feedback-helpers.ts";
import type { InspectedTarget } from "./inspect";
import { quickDraft } from "./quick-draft.svelte.ts";
import type { NormBox } from "./shot-annotate.ts";
import type { CopyEntry } from "./toml.js";
import {
  createHttpReviewTransport,
  type FeedbackIntent,
  type FeedbackPin,
  type ReviewBuildSummary,
  type ReviewCaptureRect,
  type ReviewImageInput,
  type ReviewPendingUpdate,
  type ReviewTransport,
} from "./transport.ts";
import {
  acquireBrowserDisplayStream,
  describeCaptureError,
  hasDisplayMediaApi,
  startAreaVideoRecording,
  supportsVideoRecording,
  type ActiveAreaRecorder,
} from "./video-recorder.ts";

export type { FeedbackIntent } from "./transport.ts";

type CaptureMode = "screenshot" | "video";

export type PillAnchor = "bottom-right" | "bottom-left" | "top-right" | "top-left";

export interface PillOffset {
  x?: number | undefined;
  y?: number | undefined;
}

interface FeedbackConfig {
  endpoint: string;
  feedbackLabel?: string | undefined;
  app?: string | undefined;
  branch?: string | undefined;
  commit?: string | undefined;
  dirty?: boolean | undefined;
  transport?: ReviewTransport | undefined;
  onCopyOverrides?: ((overrides: Record<string, CopyEntry>) => void) | undefined;
}

interface PinOptions {
  later?: boolean | undefined;
  image?: ReviewImageInput | undefined;
  images?: readonly ReviewImageInput[] | undefined;
}

class DevFeedbackStore {
  inspecting = $state(false);
  regionCapturing = $state(false);
  captureMode = $state<CaptureMode>("screenshot");
  recordingRect = $state<ReviewCaptureRect | null>(null);
  recordingElapsedMs = $state(0);
  captureError = $state<string | null>(null);
  drawerOpen = $state(false);
  buildPopoverOpen = $state(false);
  buildSummary = $state<ReviewBuildSummary | null>(null);
  buildSummaryLoading = $state(false);
  buildBranch = $state<string | undefined>(undefined);
  buildCommit = $state<string | undefined>(undefined);
  buildDirty = $state(false);
  pendingUpdate = $state<ReviewPendingUpdate | null>(null);
  restartingUpdate = $state(false);
  pins = $state<FeedbackPin[]>([]);
  selected = $state<InspectedTarget | null>(null);
  hovered = $state<InspectedTarget | null>(null);
  feedbackLabel = $state("pnpm issue ready");
  private transport: ReviewTransport = createHttpReviewTransport();
  private recorder: ActiveAreaRecorder | null = null;
  private errorTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeUpdate: (() => void) | null = null;
  private app: string | undefined = undefined;
  private onCopyOverrides: ((overrides: Record<string, CopyEntry>) => void) | undefined = undefined;

  get openPins(): FeedbackPin[] {
    return this.pins.filter((p) => p.status === "open" || p.status === "later" || p.status === "in_progress");
  }

  get canCapture(): boolean {
    return typeof this.transport.captureScreenshot === "function";
  }

  get canCaptureVideo(): boolean {
    return (
      supportsVideoRecording() && (typeof this.transport.acquireVideoStream === "function" || hasDisplayMediaApi())
    );
  }

  get isRecording(): boolean {
    return this.recordingRect !== null;
  }

  get canOpenTracker(): boolean {
    return typeof this.transport.openTracker === "function";
  }

  openTracker(issueId?: string): void {
    this.transport.openTracker?.(issueId);
  }

  clearCaptureError(): void {
    this.captureError = null;
    if (this.errorTimer) {
      clearTimeout(this.errorTimer);
      this.errorTimer = null;
    }
  }

  private showCaptureError(message: string): void {
    this.clearCaptureError();
    this.captureError = message;
    this.errorTimer = setTimeout(() => {
      this.captureError = null;
      this.errorTimer = null;
    }, 5000);
  }

  startRegionCapture(mode: CaptureMode = "screenshot", returnToDrawer = false): void {
    const reopen = returnToDrawer || this.drawerOpen;
    this.cancelAreaVideo();
    this.stopInspect();
    this.clearCaptureError();
    if (this.drawerOpen) this.drawerOpen = false;
    quickDraft.reopenOnCancel = reopen;
    this.captureMode = mode === "video" && this.canCaptureVideo ? "video" : "screenshot";
    this.regionCapturing = true;
  }

  cancelCapture(): void {
    this.cancelAreaVideo();
    this.regionCapturing = false;
    this.captureMode = "screenshot";
    quickDraft.cancelReplace();
    if (quickDraft.reopenOnCancel) {
      quickDraft.reopenOnCancel = false;
      this.drawerOpen = true;
    }
  }

  setCaptureMode(mode: CaptureMode): void {
    if (mode === "video" && !this.canCaptureVideo) return;
    this.captureMode = mode;
  }

  async startAreaVideo(rect: ReviewCaptureRect): Promise<void> {
    this.regionCapturing = false;
    this.clearCaptureError();
    if (!this.canCaptureVideo) {
      this.captureMode = "screenshot";
      this.showCaptureError("Video capture is not supported in this browser");
      return;
    }
    try {
      const source = this.transport.acquireVideoStream
        ? await this.transport.acquireVideoStream()
        : await acquireBrowserDisplayStream();
      if (!source) {
        this.captureMode = "screenshot";
        this.showCaptureError("Could not start area video capture");
        return;
      }
      this.recordingRect = rect;
      this.recordingElapsedMs = 0;
      this.recorder = await startAreaVideoRecording({
        source,
        rect,
        onTick: (ms) => {
          this.recordingElapsedMs = ms;
        },
        onAutoStop: (clip) => {
          this.finishVideoSession(clip);
        },
      });
    } catch (err: unknown) {
      this.resetVideoState();
      this.showCaptureError(describeCaptureError(err));
    }
  }

  async stopAreaVideo(): Promise<void> {
    const active = this.recorder;
    if (!active) return;
    this.recorder = null;
    const clip = await active.stop();
    this.finishVideoSession(clip);
  }

  cancelAreaVideo(): void {
    const active = this.recorder;
    this.resetVideoState();
    active?.cancel();
  }

  private resetVideoState(): void {
    this.recorder = null;
    this.recordingRect = null;
    this.recordingElapsedMs = 0;
    this.captureMode = "screenshot";
  }

  private finishVideoSession(clip: ReviewImageInput | null): void {
    this.resetVideoState();
    const shouldReopen = quickDraft.reopenOnCancel;
    quickDraft.reopenOnCancel = false;
    if (clip) {
      quickDraft.append(clip);
      this.drawerOpen = true;
      return;
    }
    quickDraft.cancelReplace();
    if (shouldReopen) this.drawerOpen = true;
  }

  async openQuickIssue(autoShot = true): Promise<void> {
    this.cancelAreaVideo();
    this.stopInspect();
    this.regionCapturing = false;
    this.captureMode = "screenshot";
    quickDraft.reopenOnCancel = false;
    quickDraft.cancelReplace();
    if (autoShot && this.canCapture && !this.drawerOpen && quickDraft.count === 0) {
      const shot = await this.captureScreenshot();
      if (shot) quickDraft.append(shot);
    }
    this.drawerOpen = true;
  }

  async openQuickWithHighlight(box: NormBox): Promise<void> {
    this.stopInspect();
    this.regionCapturing = false;
    this.captureMode = "screenshot";
    quickDraft.reopenOnCancel = false;
    if (this.canCapture) {
      const shot = await this.captureScreenshot();
      if (shot) quickDraft.append(shot, [box]);
    }
    quickDraft.cancelReplace();
    this.drawerOpen = true;
  }

  captureScreenshot(rect?: ReviewCaptureRect): Promise<ReviewImageInput | null> {
    return captureWithoutOverlays(this.transport, rect);
  }

  configure(config: FeedbackConfig): void {
    this.unsubscribeUpdate?.();
    this.unsubscribeUpdate = null;
    this.transport = config.transport ?? createHttpReviewTransport(config.endpoint);
    if (config.feedbackLabel) this.feedbackLabel = config.feedbackLabel;
    this.app = config.app;
    this.buildBranch = config.branch;
    this.buildCommit = config.commit;
    this.buildDirty = config.dirty === true;
    this.onCopyOverrides = config.onCopyOverrides;
    this.bindPendingUpdates();
  }

  private bindPendingUpdates(): void {
    if (this.transport.loadPendingUpdate) {
      void this.transport.loadPendingUpdate().then((pending) => {
        this.pendingUpdate = pending;
      });
    }
    const unsub = this.transport.onPendingUpdateChanged?.((pending) => {
      this.pendingUpdate = pending;
      if (!pending) this.restartingUpdate = false;
    });
    if (typeof unsub === "function") this.unsubscribeUpdate = unsub;
  }

  restartToUpdate(): void {
    if (this.restartingUpdate || !this.transport.restartToUpdate) return;
    this.restartingUpdate = true;
    this.transport.restartToUpdate();
  }

  toggleBuildPopover(): void {
    const next = !this.buildPopoverOpen;
    this.buildPopoverOpen = next;
    if (next) {
      this.drawerOpen = false;
      void this.refreshBuildSummary();
    }
  }

  async refreshBuildSummary(): Promise<void> {
    if (!this.buildCommit || !this.transport.loadBuildSummary) {
      this.buildSummary = null;
      return;
    }
    this.buildSummaryLoading = true;
    try {
      this.buildSummary = await this.transport.loadBuildSummary(this.buildCommit, this.app);
    } catch {
      this.buildSummary = null;
    } finally {
      this.buildSummaryLoading = false;
    }
  }

  toggleInspect(): boolean {
    this.inspecting = !this.inspecting;
    if (!this.inspecting) {
      this.hovered = null;
      this.selected = null;
    }
    return this.inspecting;
  }

  stopInspect(): void {
    this.inspecting = false;
    this.hovered = null;
    this.selected = null;
  }

  selectTarget(target: InspectedTarget | null): void {
    this.selected = target;
  }

  private applySnapshot(snap: {
    pins: FeedbackPin[];
    copy?: Record<string, CopyEntry> | undefined;
    branch?: string | undefined;
    commit?: string | undefined;
    dirty?: boolean | undefined;
    label?: string | undefined;
  }): void {
    this.pins = snap.pins;
    this.buildBranch ??= snap.branch;
    this.buildCommit ??= snap.commit;
    if (snap.dirty === true) this.buildDirty = true;
    if (snap.label) this.feedbackLabel = snap.label;
    if (snap.copy && Object.keys(snap.copy).length > 0) this.onCopyOverrides?.(snap.copy);
  }

  async load(): Promise<void> {
    try {
      this.applySnapshot(await this.transport.load());
    } catch (err: unknown) {
      console.warn("[dev-review] failed to load feedback:", err);
    }
  }

  private pinAttachments(opts: PinOptions): { images?: readonly ReviewImageInput[]; image?: ReviewImageInput } {
    if (opts.images && opts.images.length > 0) return { images: opts.images };
    return opts.image ? { image: opts.image } : {};
  }

  async addPin(target: InspectedTarget, intent: FeedbackIntent, note: string, opts: PinOptions = {}): Promise<void> {
    const cleanNote = note.trim() || `${intent} this control`;
    const created = await this.transport.createPin({
      ...(this.app ? { app: this.app } : {}),
      ...(this.buildBranch ? { branch: this.buildBranch } : {}),
      ...(this.buildCommit ? { commit: this.buildCommit } : {}),
      intent,
      note: cleanNote,
      status: opts.later ? "later" : "open",
      copyId: target.copyId,
      svelteLoc: target.svelteLoc,
      selector: target.selector,
      text: target.text,
      ...this.pinAttachments(opts),
    });
    if (created) this.pins = [...this.pins, created];
  }

  async addQuickIssue(note: string, opts: PinOptions = {}): Promise<void> {
    const clean = note.trim();
    if (!clean) return;
    const created = await this.transport.createPin({
      ...(this.app ? { app: this.app } : {}),
      ...(this.buildBranch ? { branch: this.buildBranch } : {}),
      ...(this.buildCommit ? { commit: this.buildCommit } : {}),
      intent: "note",
      note: clean,
      status: opts.later ? "later" : "open",
      ...this.pinAttachments(opts),
    });
    if (created) this.pins = [...this.pins, created];
  }

  async deletePin(id: string): Promise<void> {
    this.pins = this.pins.filter((p) => p.id !== id);
    try {
      await this.transport.dismissPin(id);
    } catch (err: unknown) {
      console.warn("[dev-review] failed to dismiss pin:", err);
    }
  }

  formatPromptForAgent(): string {
    return formatPinsForAgent(this.openPins);
  }
}

export const devFeedback = new DevFeedbackStore();
