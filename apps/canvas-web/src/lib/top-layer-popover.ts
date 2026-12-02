import type { Action } from "svelte/action";

/**
 * Single sanctioned top-layer DOM Popover API action (`showPopover`/`hidePopover`).
 * Keeps floating chrome above `backdrop-filter` / `overflow-x-auto` containers without ad-hoc `$effect`s.
 */
export const topLayerPopover: Action<HTMLElement, boolean> = (node, open) => {
  const sync = (isOpen: boolean): void => {
    if (isOpen) {
      if (node.isConnected && typeof node.showPopover === "function" && !node.matches(":popover-open")) {
        node.showPopover();
      }
      return;
    }
    if (typeof node.hidePopover === "function" && node.matches(":popover-open")) {
      node.hidePopover();
    }
  };

  sync(open);
  return {
    update: sync,
    destroy: () => sync(false),
  };
};
