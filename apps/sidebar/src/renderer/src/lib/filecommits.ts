// A line an older build committed to a day from the switch on (daythreads.ts filingCommits): filed
// into that day's thread, once, as soon as it's seen here (the phone does the same, and filing twice
// changes nothing). Not undoable: nobody here did it.
import { filingCommits } from "$shared/daythreads";
import { store } from "./store.svelte";

function fileThem(): void {
  const drafts = filingCommits(store.model);
  if (drafts.length) void store.append(drafts);
}

/** From the log as it loaded, and after each fact that arrives. */
export function fileCommits(): void {
  fileThem();
  window.sidebar.onEvents(() => setTimeout(fileThem, 0));
}
