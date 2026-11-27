import type { InspectedTarget } from "./inspect";

export type FeedbackIntent = "remove" | "change" | "move" | "style" | "note";

export type PillCorner = "bottom-right" | "bottom-left" | "top-right" | "top-left";

interface FeedbackPin {
  id: string;
  createdAt: string;
  status: "open" | "resolved";
  intent: FeedbackIntent;
  note: string;
  copyId: string | null;
  svelteLoc: string | null;
  selector: string;
  text: string;
}

class DevFeedbackStore {
  inspecting = $state(false);
  drawerOpen = $state(false);
  pins = $state<FeedbackPin[]>([]);
  selected = $state<InspectedTarget | null>(null);
  hovered = $state<InspectedTarget | null>(null);
  private endpoint = "/__dev/feedback";
  private feedbackLabel = ".local/ui-feedback.json";

  get openPins(): FeedbackPin[] {
    return this.pins.filter((p) => p.status === "open");
  }

  configure(endpoint: string, feedbackLabel: string): void {
    this.endpoint = endpoint;
    this.feedbackLabel = feedbackLabel;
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
    if (!import.meta.env.DEV) return;
    try {
      const res = await fetch(this.endpoint);
      if (!res.ok) return;
      const data = (await res.json()) as { pins?: FeedbackPin[] };
      if (Array.isArray(data.pins)) this.pins = data.pins;
    } catch (err: unknown) {
      console.warn("[dev-review] failed to load feedback pins:", err);
    }
  }

  async addPin(target: InspectedTarget, intent: FeedbackIntent, note: string): Promise<void> {
    const pin: FeedbackPin = {
      id: `fb-${Date.now().toString(36)}`,
      createdAt: new Date().toISOString(),
      status: "open",
      intent,
      note: note.trim() || `${intent} this control`,
      copyId: target.copyId,
      svelteLoc: target.svelteLoc,
      selector: target.selector,
      text: target.text,
    };
    this.pins = [...this.pins, pin];
    await this.persist();
  }

  async deletePin(id: string): Promise<void> {
    this.pins = this.pins.filter((p) => p.id !== id);
    await this.persist();
  }

  formatPromptForAgent(): string {
    const open = this.openPins;
    if (open.length === 0) return "No open UI feedback pins.";
    const lines = [`Address these UI feedback pins (also saved in ${this.feedbackLabel}):`, ""];
    for (const [i, pin] of open.entries()) {
      const loc = pin.svelteLoc ? ` (${pin.svelteLoc})` : "";
      const copy = pin.copyId ? ` [copy: ${pin.copyId}]` : "";
      lines.push(
        `${i + 1}. **${pin.intent.toUpperCase()}**${loc}${copy}: ${pin.note} — target \`${pin.selector}\` ("${pin.text}")`,
      );
    }
    return lines.join("\n");
  }

  private async persist(): Promise<void> {
    if (!import.meta.env.DEV) return;
    try {
      await fetch(this.endpoint, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ pins: $state.snapshot(this.pins) }),
      });
    } catch (err: unknown) {
      console.warn("[dev-review] failed to persist feedback pins:", err);
    }
  }
}

export const devFeedback = new DevFeedbackStore();
