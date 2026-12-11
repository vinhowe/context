import type { CopyEntry, Issue } from "@context/issues/core";
import type { InspectedTarget } from "./inspect";
import { createPendingShotsState, PendingShotsController } from "./pending-shots.ts";
import type { NormBox } from "./shot-annotate.ts";
import {
  createHttpReviewTransport,
  issueIntent,
  type FeedbackIntent,
  type ReviewBuildSummary,
  type ReviewCaptureRect,
  type ReviewImageInput,
  type ReviewPendingUpdate,
  type ReviewPinInput,
  type ReviewSnapshot,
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

/** Create a Svelte 5 reactive `PendingShotsController` backed by `$state`. */
export function createReactiveShots(): PendingShotsController {
  const state = $state(createPendingShotsState());
  return new PendingShotsController(state);
}

class QuickDraftStore extends PendingShotsController {
  note = $state("");
  later = $state(false);
  reopenOnCancel = $state(false);

  constructor() {
    const state = $state(createPendingShotsState());
    super(state);
  }

  override reset(): void {
    this.note = "";
    this.later = false;
    this.reopenOnCancel = false;
    super.reset();
  }
}

export const quickDraft = new QuickDraftStore();

async function captureWithoutOverlays(
  transport: ReviewTransport,
  rect?: ReviewCaptureRect,
): Promise<ReviewImageInput | null> {
  if (typeof transport.captureScreenshot !== "function") return null;
  const overlays = [...document.querySelectorAll<HTMLElement>("[data-dev-overlay]")];
  const prev = overlays.map((el) => el.style.visibility);
  for (const el of overlays) el.style.visibility = "hidden";
  try {
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    return (await transport.captureScreenshot(rect)) ?? null;
  } finally {
    for (const [i, el] of overlays.entries()) el.style.visibility = prev[i] ?? "";
  }
}

function formatPinsForAgent(open: readonly Issue[]): string {
  if (open.length === 0) return "No open UI feedback items.";
  const lines = [`Address these open issues (see \`pnpm issue ready\`):`, ""];
  for (const [i, pin] of open.entries()) {
    const tag = pin.app ? `[${pin.app}] ` : "";
    const loc = pin.context?.svelteLoc ? ` (${pin.context.svelteLoc})` : "";
    const copy = pin.context?.copyId ? ` [copy: ${pin.context.copyId}]` : "";
    const target = pin.context?.selector ? `, target \`${pin.context.selector}\` ("${pin.context.text ?? ""}")` : "";
    const intent = issueIntent(pin).toUpperCase();
    lines.push(`${String(i + 1)}. ${tag}${pin.id} **${intent}**${loc}${copy}: ${pin.title}${target}`);
  }
  return lines.join("\n");
}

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
  pins = $state<Issue[]>([]);
  selected = $state<InspectedTarget | null>(null);
  hovered = $state<InspectedTarget | null>(null);
  feedbackLabel = $state("pnpm issue ready");
  private transport: ReviewTransport = createHttpReviewTransport();
  private recorder: ActiveAreaRecorder | null = null;
  private errorTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeUpdate: (() => void) | null = null;
  private app: string | undefined = undefined;
  private onCopyOverrides: ((overrides: Record<string, CopyEntry>) => void) | undefined = undefined;

  get openPins(): Issue[] {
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
      this.restartingUpdate = false;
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

  private applySnapshot(snap: ReviewSnapshot): void {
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

  private async submitPin(input: ReviewPinInput, opts: PinOptions): Promise<void> {
    const attachments =
      opts.images && opts.images.length > 0 ? { images: opts.images } : opts.image ? { image: opts.image } : {};
    const created = await this.transport.createPin({
      ...(this.app ? { app: this.app } : {}),
      ...(this.buildBranch ? { branch: this.buildBranch } : {}),
      ...(this.buildCommit ? { commit: this.buildCommit } : {}),
      ...input,
      status: opts.later ? "later" : "open",
      ...attachments,
    });
    if (created) this.pins = [...this.pins, created];
  }

  async addPin(target: InspectedTarget, intent: FeedbackIntent, note: string, opts: PinOptions = {}): Promise<void> {
    await this.submitPin(
      {
        intent,
        note: note.trim() || `${intent} this control`,
        copyId: target.copyId,
        svelteLoc: target.svelteLoc,
        selector: target.selector,
        text: target.text,
      },
      opts,
    );
  }

  async addQuickIssue(note: string, opts: PinOptions = {}): Promise<void> {
    const clean = note.trim();
    if (!clean) return;
    await this.submitPin({ intent: "note", note: clean }, opts);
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
