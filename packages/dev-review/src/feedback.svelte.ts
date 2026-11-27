import type { InspectedTarget } from "./inspect";
import type { CopyEntry } from "./toml.js";
import {
  createHttpReviewTransport,
  type FeedbackIntent,
  type FeedbackPin,
  type ReviewImageInput,
  type ReviewTransport,
} from "./transport.ts";

export type { FeedbackIntent } from "./transport.ts";

export type PillAnchor = "bottom-right" | "bottom-left" | "top-right" | "top-left";

export interface PillOffset {
  x?: number | undefined;
  y?: number | undefined;
}

interface FeedbackConfig {
  endpoint: string;
  feedbackLabel?: string | undefined;
  app?: string | undefined;
  transport?: ReviewTransport | undefined;
  onCopyOverrides?: ((overrides: Record<string, CopyEntry>) => void) | undefined;
}

interface PinOptions {
  later?: boolean | undefined;
  image?: ReviewImageInput | undefined;
}

class DevFeedbackStore {
  inspecting = $state(false);
  drawerOpen = $state(false);
  pins = $state<FeedbackPin[]>([]);
  selected = $state<InspectedTarget | null>(null);
  hovered = $state<InspectedTarget | null>(null);
  feedbackLabel = $state("pnpm issue ready");
  private transport: ReviewTransport = createHttpReviewTransport();
  private app: string | undefined = undefined;
  private branch: string | undefined = undefined;
  private onCopyOverrides: ((overrides: Record<string, CopyEntry>) => void) | undefined = undefined;

  get openPins(): FeedbackPin[] {
    return this.pins.filter((p) => p.status === "open" || p.status === "later" || p.status === "in_progress");
  }

  configure(config: FeedbackConfig): void {
    this.transport = config.transport ?? createHttpReviewTransport(config.endpoint);
    if (config.feedbackLabel) this.feedbackLabel = config.feedbackLabel;
    this.app = config.app;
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
