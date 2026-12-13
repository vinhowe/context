// Imperative focus registry for mounted workspace panes.
// Each pane surface registers its own focus handler by paneId so focus handoffs
// (returning from the sidebar, keyboard pane navigation, closing/restoring panes)
// ask the owning surface directly instead of guessing DOM selectors.
// Plain Map (not SvelteMap): imperative focus registration must never trigger Svelte effect loops.

export type PaneFocusHandler = () => void;

export class PaneFocusRegistry {
  private readonly handlers = new Map<string, PaneFocusHandler>();
  private pendingPaneId: string | null = null;

  register(paneId: string, focus: PaneFocusHandler): () => void {
    this.handlers.set(paneId, focus);
    if (this.pendingPaneId === paneId) {
      this.pendingPaneId = null;
      focus();
    }
    return () => {
      if (this.handlers.get(paneId) === focus) {
        this.handlers.delete(paneId);
      }
      if (this.pendingPaneId === paneId) {
        this.pendingPaneId = null;
      }
    };
  }

  /**
   * Focus a mounted pane immediately, or queue the request if the pane is about to mount
   * (e.g. right after splitting a pane, toggling zoom, or switching tasks).
   * Only the latest pending paneId is retained so rapid switches never pile up.
   */
  focus(paneId: string | null | undefined): boolean {
    if (!paneId) {
      this.pendingPaneId = null;
      return false;
    }
    const handler = this.handlers.get(paneId);
    if (handler) {
      this.pendingPaneId = null;
      handler();
      return true;
    }
    this.pendingPaneId = paneId;
    return false;
  }

  cancelPending(): void {
    this.pendingPaneId = null;
  }

  has(paneId: string): boolean {
    return this.handlers.has(paneId);
  }

  clear(): void {
    this.handlers.clear();
    this.pendingPaneId = null;
  }
}
