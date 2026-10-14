// The panel's model, kept up to date from the hub (hub.ts): the panes read it and follow `rev`.
import type { Model } from "$shared/model";
import { Feed } from "./hub";

export const live = $state({ rev: 0 });

export const feed = new Feed(() => {
  live.rev++;
});

/** The model, as of the latest revision (read `live.rev` first, to follow it). */
export const model = (): Model => feed.model;
