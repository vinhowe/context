import type {
  ActionDescriptor,
  CardShape,
  CardStyle,
  CardStyleView,
  ClientKind,
  ConnectorCap,
  ConnectorRouting,
  ConnectorStyleView,
  ContextAction,
  EditSessionView,
  EraserMode,
  ImageAssetDescriptor,
  InkStyleView,
  LinkUnfurlSize,
  LinkUnfurlStyleView,
  MediaFrame,
  MediaStyleView,
  PeerCursor,
  SectionStyleView,
  SelectionOverlayView,
  SemanticNode,
  SemanticTree,
  TextAlign,
  TextFont,
  TextSizing,
  TextStyleView,
  ToolPrefsSnapshot,
  VisibleConnector,
  VisibleSection,
} from "./generated-dtos.ts";
import type { TextVerticalAlign } from "./generated-style-dtos.ts";

export type {
  ActionDescriptor,
  CardShape,
  CardStyle,
  CardStyleView,
  ClientKind,
  ConnectorCap,
  ConnectorRouting,
  ConnectorStyleView,
  ContextAction,
  EditSessionView,
  EraserMode,
  ImageAssetDescriptor,
  InkStyleView,
  LinkUnfurlSize,
  LinkUnfurlStyleView,
  MediaFrame,
  MediaStyleView,
  PeerCursor,
  SectionStyleView,
  SelectionOverlayView,
  SemanticNode,
  SemanticTree,
  TextAlign,
  TextFont,
  TextSizing,
  TextStyleView,
  TextVerticalAlign,
  ToolPrefsSnapshot,
  VisibleConnector,
  VisibleSection,
};

/** Per-property multi-selection value: `T` when uniform across all applicable nodes, `null` when mixed. */
export type MixedValue<T> = T | null;

export interface TextSpliceInput {
  nodeId: string;
  start: number;
  delLen: number;
  insert: string;
  nextCaret: number;
}

interface MathRun {
  x: number;
  y: number;
  width: number;
  height: number;
  font_size: number;
  text: string;
  italic: boolean;
  is_mono: boolean;
}

interface MathRule {
  x: number;
  y: number;
  width: number;
  thickness: number;
}

export interface MathLayout {
  width: number;
  height: number;
  baseline: number;
  runs: MathRun[];
  rules: MathRule[];
  spoken_label: string;
  math_ml: string;
  is_fallback: boolean;
}

export interface CanvasContextMenuState {
  x: number;
  y: number;
  actions: ContextAction[];
}

export const EMPTY_SELECTION_OVERLAY: SelectionOverlayView = {
  selected_ids: [],
  selection_box: null,
  handles: [],
  rotate_handle: null,
  hover_box: null,
  marquee: null,
  lasso_polygon: [],
  creating_text: null,
  creating_card: null,
  creating_section: null,
  connector_handles: null,
  connector_snap_point: null,
  snap_guides: [],
  active_text_style: null,
  active_card_style: null,
  active_ink_style: null,
  active_section_style: null,
  active_connector_style: null,
  active_media_style: null,
  active_link_unfurl_style: null,
  active_media_lock: null,
  active_aspect_lock: null,
  can_group: false,
  can_ungroup: false,
  context_actions: [],
  hover_cursor: "default",
};

export type DoubleClickOutcome =
  | { kind: "none" }
  | { kind: "edit_section"; node_id: string }
  | { kind: "edit_connector"; node_id: string }
  | { kind: "edit_widget_title"; node_id: string }
  | { kind: "activate_widget"; node_id: string }
  | { kind: "entered_group"; group_id: string }
  | { kind: "edit_card"; session: EditSessionView };
