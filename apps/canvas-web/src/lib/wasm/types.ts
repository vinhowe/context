import type { OklchColor } from "#lib/color";

export interface SemanticNode {
  id: string;
  role: string;
  label: string;
  heading_level?: number | null;
  spoken_math?: string | null;
  math_ml?: string | null;
  markdown_source?: string | null;
  source_id?: string | null;
  target_id?: string | null;
  children?: SemanticNode[];
}

export type RunKind = "prose" | "heading" | "code" | "math" | "math_fallback";

export interface TextSpliceInput {
  nodeId: string;
  start: number;
  delLen: number;
  insert: string;
  nextCaret: number;
}

interface LayoutRun {
  x: number;
  y: number;
  width: number;
  height: number;
  font_size: number;
  bold: boolean;
  italic: boolean;
  kind: RunKind;
  text: string;
  byte_start: number;
  byte_end: number;
}

interface LayoutRule {
  x: number;
  y: number;
  width: number;
  thickness: number;
}

interface LayoutPill {
  rect: { x: number; y: number; width: number; height: number };
  is_error: boolean;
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

interface CardLayout {
  size_width: number;
  size_height: number;
  runs: LayoutRun[];
  rules: LayoutRule[];
  pills: LayoutPill[];
  heading_level: number | null;
  spoken_text: string;
  math_ml: string | null;
}

type CardChrome = "card" | "loose";
type TextSizing = "auto_height" | "auto_width" | "fixed";
export type TextAlign = "left" | "center" | "right";
export type TextFont = "serif" | "sans" | "rounded" | "sketch" | "mono";

/** Per-property multi-selection value: `T` when uniform across all applicable nodes, `null` when mixed. */
export type MixedValue<T> = T | null;

export interface CardStyle {
  chrome: CardChrome;
  sizing: TextSizing;
  align: TextAlign;
  font: TextFont;
  base_font_size: number;
  text_color?: OklchColor | null;
}

export interface TextStyleView {
  sizing: MixedValue<TextSizing>;
  align: MixedValue<TextAlign>;
  font: MixedValue<TextFont>;
  base_font_size: MixedValue<number>;
}

type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

interface ScreenBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation_rad: number;
}

interface ScreenHandle {
  kind: ResizeHandle;
  x: number;
  y: number;
}

interface ScreenSnapGuide {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  is_gap: boolean;
}

export interface InkStyleView {
  color: MixedValue<OklchColor>;
  base_width: MixedValue<number>;
}

export type ConnectorCap = "none" | "arrow";

interface ConnectorHandlesView {
  start: { x: number; y: number };
  end: { x: number; y: number };
  start_bound: boolean;
  end_bound: boolean;
}

export interface SectionStyleView {
  fill: MixedValue<OklchColor>;
}

export interface ConnectorStyleView {
  color: MixedValue<OklchColor>;
  width: MixedValue<number>;
  start_cap: MixedValue<ConnectorCap>;
  end_cap: MixedValue<ConnectorCap>;
}

export interface VisibleSection {
  node_id: string;
  title: string;
  fill: OklchColor;
  header_x: number;
  header_y: number;
  header_width: number;
  header_height: number;
  screen_x: number;
  screen_y: number;
  screen_width: number;
  screen_height: number;
  zoom: number;
  is_selected: boolean;
}

export interface VisibleConnector {
  node_id: string;
  label: string | null;
  mid_x: number;
  mid_y: number;
  color: OklchColor;
  zoom: number;
  is_selected: boolean;
}

export interface ContextAction {
  id: string;
  copy_id: string;
  fallback_title: string;
  shortcut: string | null;
  destructive: boolean;
}

export interface CanvasContextMenuState {
  x: number;
  y: number;
  actions: ContextAction[];
}

export interface SelectionOverlayView {
  selected_ids: string[];
  selection_box: ScreenBox | null;
  handles: ScreenHandle[];
  rotate_handle: { x: number; y: number } | null;
  hover_box: ScreenBox | null;
  marquee: { x: number; y: number; width: number; height: number } | null;
  lasso_polygon: { x: number; y: number }[];
  creating_text: { x: number; y: number; width: number; height: number } | null;
  creating_card: { x: number; y: number; width: number; height: number } | null;
  creating_section: { x: number; y: number; width: number; height: number } | null;
  connector_handles: ConnectorHandlesView | null;
  connector_snap_point: { x: number; y: number } | null;
  snap_guides: ScreenSnapGuide[];
  active_text_style: TextStyleView | null;
  active_ink_style: InkStyleView | null;
  active_section_style: SectionStyleView | null;
  active_connector_style: ConnectorStyleView | null;
  can_group: boolean;
  can_ungroup: boolean;
  context_actions: ContextAction[];
  hover_cursor: string;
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
  active_ink_style: null,
  active_section_style: null,
  active_connector_style: null,
  can_group: false,
  can_ungroup: false,
  context_actions: [],
  hover_cursor: "default",
};

export interface RenderedCard {
  node_id: string;
  screen_x: number;
  screen_y: number;
  screen_width: number;
  screen_height: number;
  rotation_rad: number;
  zoom: number;
  is_editing: boolean;
  style: CardStyle;
  layout: CardLayout;
}

export interface EditSessionView {
  node_id: string;
  screen_x: number;
  screen_y: number;
  screen_width: number;
  screen_height: number;
  rotation_rad: number;
  use_upright_lens: boolean;
  zoom: number;
  text: string;
  caret_utf16: number;
  style: CardStyle;
}

export interface SemanticTree {
  reading_order: SemanticNode[];
  raw_ink_stroke_count?: number;
}

export type EraserMode = "vector_split" | "whole_stroke";

export interface ToolPrefsSnapshot {
  pen_presets: [number, number, number];
  active_pen_preset: number;
  eraser_presets: [number, number, number];
  active_eraser_preset: number;
  eraser_mode: EraserMode;
  color_presets: OklchColor[];
  active_color_index: number;
  vim_mode: boolean;
}

export interface ActionDescriptor {
  id: string;
  copy_id: string;
  fallback_title: string;
  category: string;
  shortcut: string | null;
  enabled: boolean;
  disabled_reason_copy_id: string | null;
  check?: { kind: "checkbox" | "radio"; checked: boolean; mixed?: boolean } | null;
}

export type ClientKind = "web" | "ipad" | "desktop" | "agent" | "guest";

export interface PeerCursor {
  client_id: string;
  display_name: string;
  is_agent: boolean;
  client_kind?: ClientKind;
  screen_x: number | null;
  screen_y: number | null;
  tool: string;
  hue: number;
}
