// The renderer's copy of the projection. Main owns the log; we take every event it has, then each
// batch as it arrives: written here (applied here first: append), or come in from another device
// through the hub. Events are
// kept in the order every device agrees on, so one arriving late (from a device that was offline)
// replays the projection rather than applying out of order. `rev` is the single reactive signal:
// anything derived from the model reads it so it recomputes when facts arrive.
import { newId } from "$shared/ids";
import type { Draft, Ev, Model } from "$shared/model";
import { Timeline } from "$shared/timeline";
import type { SyncStatus } from "$shared/ipc";

class Store {
  private timeline = new Timeline();
  /** The device this is (main says): what this window's facts are stamped as. */
  private device = "";
  rev = $state(0);
  ready = $state(false);
  sync = $state<SyncStatus>({ state: "off", pending: 0 });

  /** Replaced wholesale when a late event means replaying, so always read it through the store. */
  get model(): Model {
    return this.timeline.model;
  }

  private loading: Promise<void> | null = null;

  /** Once per page, however many parts of it ask (each writing tab does): the whole log comes
   *  over from main only the once. */
  init(): Promise<void> {
    return (this.loading ??= this.load());
  }

  private async load(): Promise<void> {
    // Subscribe before loading so nothing that arrives in between is lost (the timeline drops
    // anything it already has).
    window.sidebar.onEvents((evs) => {
      if (this.timeline.add(evs).added.length && this.ready) this.rev++;
    });
    window.sidebar.onSync((s) => (this.sync = s));
    const [events, sync, device] = await Promise.all([
      window.sidebar.load(),
      window.sidebar.syncStatus(),
      window.sidebar.device(),
    ]);
    this.timeline.add(events);
    this.sync = sync;
    this.device = device;
    this.ready = true;
    this.rev++;
  }

  /** New facts: stamped and applied here at once, so what they change is on screen in the frame
   *  that made them (no frame between, with the old state gone and the new not come: a flash),
   *  then written by main. Nothing here waits for that: what follows a change follows it at once.
   *  If main can't write them, the copy here is loaded again from its log, and that's reported. */
  append(drafts: Draft[]): string[] {
    const at = new Date().toISOString();
    const evs = drafts.map((d): Ev => ({ id: newId(), v: 1, at, actor: "you", device: this.device, ...d }));
    if (this.timeline.add(evs).added.length) this.rev++;
    window.sidebar.append(evs).catch((err: unknown) => this.unwritten(err));
    return evs.map((e) => e.id);
  }

  /** Main couldn't write what was applied here: back to what its log says, and said. */
  private async unwritten(err: unknown): Promise<void> {
    const message = `not written, so undone here: ${err instanceof Error ? err.message : String(err)}`;
    window.sidebar.report({ level: "error", message, where: "store" });
    await this.reload();
  }

  /** The copy here as main's log has it, from scratch. */
  private async reload(): Promise<void> {
    const fresh = new Timeline();
    fresh.add(await window.sidebar.load());
    this.timeline = fresh;
    this.rev++;
  }
}

export const store = new Store();
