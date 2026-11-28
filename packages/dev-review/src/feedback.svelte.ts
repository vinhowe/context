import type { InspectedTarget } from "./inspect";
import type { NormBox } from "./shot-annotate.ts";
import type { CopyEntry } from "./toml.js";
import {
  createHttpReviewTransport,
  type FeedbackIntent,
  type FeedbackPin,
  type ReviewCaptureRect,
  type ReviewImageInput,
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
  commit?: string | undefined;
  transport?: ReviewTransport | undefined;
  onCopyOverrides?: ((overrides: Record<string, CopyEntry>) => void) | undefined;
}

interface PinOptions {
  later?: boolean | undefined;
  image?: ReviewImageInput | undefined;
}

class DevFeedbackStore {
  inspecting = $state(false);
  regionCapturing = $state(false);
  captureMode = $state<CaptureMode>("screenshot");
  recordingRect = $state<ReviewCaptureRect | null>(null);
  recordingElapsedMs = $state(0);
  captureError = $state<string | null>(null);
  drawerOpen = $state(false);
  pendingShot = $state<ReviewImageInput | null>(null);
  pendingBoxes = $state<NormBox[]>([]);
  pins = $state<FeedbackPin[]>([]);
  selected = $state<InspectedTarget | null>(null);
  hovered = $state<InspectedTarget | null>(null);
  feedbackLabel = $state("pnpm issue ready");
  private transport: ReviewTransport = createHttpReviewTransport();
  private recorder: ActiveAreaRecorder | null = null;
  private errorTimer: ReturnType<typeof setTimeout> | null = null;
  private app: string | undefined = undefined;
  private branch: string | undefined = undefined;
  private commit: string | undefined = undefined;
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

  startRegionCapture(mode: CaptureMode = "screenshot"): void {
    this.cancelAreaVideo();
    this.stopInspect();
    this.clearCaptureError();
    this.captureMode = mode === "video" && this.canCaptureVideo ? "video" : "screenshot";
    this.regionCapturing = true;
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
    if (!clip) return;
    this.pendingBoxes = [];
    this.pendingShot = clip;
    this.drawerOpen = true;
  }

  async openQuickIssue(autoShot = true): Promise<void> {
    this.cancelAreaVideo();
    this.stopInspect();
    this.regionCapturing = false;
    this.captureMode = "screenshot";
    this.pendingBoxes = [];
    if (autoShot && this.canCapture && !this.drawerOpen) {
      this.pendingShot = await this.captureScreenshot();
    }
    this.drawerOpen = true;
  }

  async openQuickWithHighlight(box: NormBox): Promise<void> {
    this.stopInspect();
    this.regionCapturing = false;
    this.captureMode = "screenshot";
    this.pendingBoxes = [box];
    if (this.canCapture) this.pendingShot = await this.captureScreenshot();
    this.drawerOpen = true;
  }

  async captureScreenshot(rect?: ReviewCaptureRect): Promise<ReviewImageInput | null> {
    if (!this.canCapture) return null;
    const overlays = [...document.querySelectorAll<HTMLElement>("[data-dev-overlay]")];
    const prev = overlays.map((el) => el.style.visibility);
    for (const el of overlays) el.style.visibility = "hidden";
    try {
      await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
      return (await this.transport.captureScreenshot?.(rect)) ?? null;
    } finally {
      for (const [i, el] of overlays.entries()) el.style.visibility = prev[i] ?? "";
    }
  }

  configure(config: FeedbackConfig): void {
    this.transport = config.transport ?? createHttpReviewTransport(config.endpoint);
    if (config.feedbackLabel) this.feedbackLabel = config.feedbackLabel;
    this.app = config.app;
    this.commit = config.commit;
    this.onCopyOverrides = config.onCopyOverrides;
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

  async load(): Promise<void> {
    try {
      const snap = await this.transport.load();
      this.pins = snap.pins;
      if (snap.branch) this.branch = snap.branch;
      if (!this.commit && snap.commit) this.commit = snap.commit;
      if (snap.label) this.feedbackLabel = snap.label;
      if (snap.copy && Object.keys(snap.copy).length > 0) this.onCopyOverrides?.(snap.copy);
    } catch (err: unknown) {
      console.warn("[dev-review] failed to load feedback:", err);
    }
  }

  async addPin(target: InspectedTarget, intent: FeedbackIntent, note: string, opts: PinOptions = {}): Promise<void> {
    const cleanNote = note.trim() || `${intent} this control`;
    const created = await this.transport.createPin({
      ...(this.app ? { app: this.app } : {}),
      ...(this.branch ? { branch: this.branch } : {}),
      ...(this.commit ? { commit: this.commit } : {}),
      intent,
      note: cleanNote,
      status: opts.later ? "later" : "open",
      copyId: target.copyId,
      svelteLoc: target.svelteLoc,
      selector: target.selector,
      text: target.text,
      ...(opts.image ? { image: opts.image } : {}),
    });
    if (created) this.pins = [...this.pins, created];
  }

  async addQuickIssue(note: string, opts: PinOptions = {}): Promise<void> {
    const clean = note.trim();
    if (!clean) return;
    const created = await this.transport.createPin({
      ...(this.app ? { app: this.app } : {}),
      ...(this.branch ? { branch: this.branch } : {}),
      ...(this.commit ? { commit: this.commit } : {}),
      intent: "note",
      note: clean,
      status: opts.later ? "later" : "open",
      ...(opts.image ? { image: opts.image } : {}),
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
    const open = this.openPins;
    if (open.length === 0) return "No open UI feedback items.";
    const lines = [`Address these open issues (see \`pnpm issue ready\`):`, ""];
    for (const [i, pin] of open.entries()) {
      const tag = pin.app ? `[${pin.app}] ` : "";
      const loc = pin.svelteLoc ? ` (${pin.svelteLoc})` : "";
      const copy = pin.copyId ? ` [copy: ${pin.copyId}]` : "";
      const target = pin.selector ? ` — target \`${pin.selector}\` ("${pin.text}")` : "";
      lines.push(`${i + 1}. ${tag}${pin.id} **${pin.intent.toUpperCase()}**${loc}${copy}: ${pin.note}${target}`);
    }
    return lines.join("\n");
  }
}

export const devFeedback = new DevFeedbackStore();
