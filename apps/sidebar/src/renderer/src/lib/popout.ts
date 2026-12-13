// A window of its own (main/popout.ts): the same page at #window/<thread>, the outline in a plain
// window beside the sidebar. ⌃w T (and :window) pops the pane you're in out into one, at the thread
// it shows; a pane among others goes from here, as vim's ⌃w T moves a window to a tab.
import { sidebar } from "$lib/ipc";
import type { Id } from "$shared/model";
import { closePane, panes } from "./panes.svelte";
import { used } from "./usage";
import { view } from "./view.svelte";

const HASH = "#window/";

/** This page is a window of its own (not the sidebar). */
export const poppedOut = location.hash.startsWith(HASH);

/** The thread a window of its own opened at (null: glance). */
export const openedAt = (): Id | null =>
  poppedOut ? decodeURIComponent(location.hash.slice(HASH.length)) || null : null;

/** ⌃w T: the pane you're in, in a window of its own. */
export function popOut(): void {
  used("pane.popout");
  sidebar.popOut(view.current?.id ?? "");
  if (panes.list.length > 1) closePane();
}
