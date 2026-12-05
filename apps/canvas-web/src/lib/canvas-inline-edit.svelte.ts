import type { SelectionStyleActions } from "#lib/canvas-actions";
import { syncInlineEdit } from "#lib/canvas-projection";
import type { CanvasBridge } from "#lib/wasm/bridge";

export type InlineEditKind = "section" | "connector" | "widget";

export interface InlineEditDeps {
  getBridge: () => CanvasBridge | null;
  getStyleActions: () => SelectionStyleActions;
  markDirty: () => void;
}

/** Cohesive Svelte 5 controller for inline title/label editors (sections, connectors, widgets). */
export class CanvasInlineEditController {
  sectionId = $state<string | null>(null);
  connectorId = $state<string | null>(null);
  widgetId = $state<string | null>(null);

  private readonly deps: InlineEditDeps;

  constructor(deps: InlineEditDeps) {
    this.deps = deps;
  }

  get isActive(): boolean {
    return this.sectionId !== null || this.connectorId !== null || this.widgetId !== null;
  }

  readonly set = (kind: InlineEditKind, id: string | null, shouldMarkDirty = true): void => {
    const next = syncInlineEdit(this.deps.getBridge(), kind, id, shouldMarkDirty ? this.deps.markDirty : undefined);
    if (kind === "section") this.sectionId = next;
    else if (kind === "connector") this.connectorId = next;
    else this.widgetId = next;
  };

  readonly commit = (kind: InlineEditKind, id: string, value: string): void => {
    const cur = kind === "section" ? this.sectionId : kind === "connector" ? this.connectorId : this.widgetId;
    if (cur !== id) return;
    this.set(kind, null);
    const styles = this.deps.getStyleActions();
    if (kind === "section") styles.setSectionTitle(id, value);
    else if (kind === "connector") styles.setConnectorLabel(id, value);
    else styles.setWidgetTitle(id, value);
  };

  readonly commitSection = (id: string, title: string): void => this.commit("section", id, title);
  readonly cancelSection = (): void => this.set("section", null);
  readonly commitConnector = (id: string, label: string): void => this.commit("connector", id, label);
  readonly cancelConnector = (): void => this.set("connector", null);
  readonly commitWidget = (id: string, title: string): void => this.commit("widget", id, title);
  readonly cancelWidget = (): void => this.set("widget", null);

  readonly reset = (): void => {
    this.set("section", null, false);
    this.set("connector", null, false);
    this.set("widget", null, false);
  };
}
