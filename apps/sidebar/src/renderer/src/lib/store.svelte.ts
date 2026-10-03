// The renderer's copy of the projection. Main owns the log; we take every event it has, then each
// batch as it arrives: written here, or come in from another device through the hub. Events are
// kept in the order every device agrees on, so one arriving late (from a device that was offline)
// replays the projection rather than applying out of order. `rev` is the single reactive signal:
// anything derived from the model reads it so it recomputes when facts arrive.
import type { Draft, Ev, Model } from "$shared/model";
import { Timeline } from "$shared/timeline";
import type { SyncStatus } from "../../../main/sync";

class Store {
  private timeline = new Timeline();
  rev = $state(0);
  ready = $state(false);
  sync = $state<SyncStatus>({ state: "off", pending: 0 });
  dataDir = "";

  /** Replaced wholesale when a late event means replaying, so always read it through the store. */
  get model(): Model {
    return this.timeline.model;
  }

  async init(): Promise<void> {
    // Subscribe before loading so nothing that arrives in between is lost (the timeline drops
    // anything it already has).
    window.sidebar.onEvents((evs) => {
      if (this.timeline.add(evs).added.length && this.ready) this.rev++;
    });
    window.sidebar.onSync((s) => (this.sync = s));
    const [{ events, dataDir }, sync] = await Promise.all([window.sidebar.load(), window.sidebar.syncStatus()]);
    this.timeline.add(events);
    this.sync = sync;
    this.dataDir = dataDir;
    this.ready = true;
    this.rev++;
  }

  append(drafts: Draft[]): Promise<string[]> {
    return window.sidebar.append(drafts);
  }
}

export const store = new Store();
