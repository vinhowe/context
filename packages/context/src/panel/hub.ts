// The threads log, for the panel: all of it from the hub at first (it's small), then what's new
// every few seconds, into a timeline whose model the panes read. Facts written here go straight to
// the hub, stamped as this device's.
import type { Draft, Ev } from "$shared/events";
import { newId } from "$shared/ids";
import type { Model } from "$shared/model";
import { Timeline } from "$shared/timeline";

const HUB = "http://neutron:9330";
const EVERY_MS = 4000;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export class Feed {
  private readonly timeline = new Timeline();
  private seq = 0;

  constructor(private readonly changed: (m: Model) => void) {}

  get model(): Model {
    return this.timeline.model;
  }

  /** What's new on the hub, into the model; told if anything was. */
  async pull(): Promise<void> {
    const res = await fetch(`${HUB}/events?after=${String(this.seq)}`);
    const v: unknown = await res.json();
    if (!isRecord(v) || !Array.isArray(v.events) || typeof v.seq !== "number") return;
    const events = (v.events as unknown[]).filter(
      (e): e is Ev => isRecord(e) && typeof e.id === "string" && typeof e.type === "string",
    );
    this.seq = v.seq;
    if (!events.length) return;
    this.timeline.add(events);
    this.changed(this.model);
  }

  /** Pulling now and every few seconds, quietly through a hub that can't be reached. */
  start(): void {
    const again = (): void => {
      this.pull()
        .catch(() => undefined)
        .finally(() => setTimeout(again, EVERY_MS));
    };
    again();
  }

  /** Facts, as one batch, to the hub; then pulled back. */
  async write(drafts: Draft[]): Promise<void> {
    const at = new Date().toISOString();
    const events = drafts.map((d) => ({ id: newId(), v: 1, at, actor: "context", device: "chrome", ...d }));
    const res = await fetch(`${HUB}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ events }),
    });
    if (!res.ok) throw new Error(String(res.status));
    await this.pull();
  }
}
