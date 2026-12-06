// AUTO-GENERATED from crates/canvas-client/dtos.json by scripts/gen-canvas-bindings.ts.
// Do not edit manually; run `node scripts/gen-canvas-bindings.ts`.

import type { OklchColor } from "../color.ts";

type CardChrome = "card" | "loose";

export type TextSizing = "auto_height" | "auto_width" | "fixed";

export type TextAlign = "left" | "center" | "right";

export type TextFont = "serif" | "sans" | "rounded" | "sketch" | "mono";

type ResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

export type ConnectorCap = "none" | "arrow";

export type EraserMode = "vector_split" | "whole_stroke";

export type ClientKind = "web" | "ipad" | "desktop" | "agent" | "guest";

type ActionCheckKind = "checkbox" | "radio";

type ImageAssetKind = "media_image" | "media_pdf_page" | "widget_snapshot" | "widget_html";

interface ScreenPoint {
  x: number;
  y: number;
}

interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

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

export interface CardStyle {
  chrome: CardChrome;
  sizing: TextSizing;
  align: TextAlign;
  font: TextFont;
  base_font_size: number;
  text_color?: OklchColor | null | undefined;
}

export interface TextStyleView {
  sizing: TextSizing | null;
  align: TextAlign | null;
  font: TextFont | null;
  base_font_size: number | null;
}

export interface InkStyleView {
  color: OklchColor | null;
  base_width: number | null;
}

interface ConnectorHandlesView {
  start: ScreenPoint;
  end: ScreenPoint;
  start_bound: boolean;
  end_bound: boolean;
}

export interface SectionStyleView {
  fill: OklchColor | null;
}

export interface ConnectorStyleView {
  color: OklchColor | null;
  width: number | null;
  start_cap: ConnectorCap | null;
  end_cap: ConnectorCap | null;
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

export interface SelectionOverlayView {
  selected_ids: string[];
  selection_box: ScreenBox | null;
  handles: ScreenHandle[];
  rotate_handle: ScreenPoint | null;
  hover_box: ScreenBox | null;
  marquee: ScreenRect | null;
  lasso_polygon: ScreenPoint[];
  creating_text: ScreenRect | null;
  creating_card: ScreenRect | null;
  creating_section: ScreenRect | null;
  connector_handles: ConnectorHandlesView | null;
  connector_snap_point: ScreenPoint | null;
  snap_guides: ScreenSnapGuide[];
  active_text_style: TextStyleView | null;
  active_ink_style: InkStyleView | null;
  active_section_style: SectionStyleView | null;
  active_connector_style: ConnectorStyleView | null;
  active_media_lock: boolean | null;
  active_aspect_lock: boolean | null;
  can_group: boolean;
  can_ungroup: boolean;
  context_actions: ContextAction[];
  hover_cursor: string;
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

interface ActionCheckState {
  kind: ActionCheckKind;
  checked: boolean;
  mixed?: boolean | undefined;
}

export interface ActionDescriptor {
  id: string;
  copy_id: string;
  fallback_title: string;
  category: string;
  shortcut: string | null;
  enabled: boolean;
  disabled_reason_copy_id: string | null;
  check?: ActionCheckState | null | undefined;
  ui_key_input?: string | null | undefined;
  ui_key_mods?: number | undefined;
}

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

export interface SemanticNode {
  id: string;
  role: string;
  label: string;
  screen_rect?: ScreenRect | undefined;
  children?: string[] | undefined;
  source_id?: string | null | undefined;
  target_id?: string | null | undefined;
  heading_level?: number | null | undefined;
  spoken_math?: string | null | undefined;
  math_ml?: string | null | undefined;
  markdown_source?: string | null | undefined;
}

export interface SemanticTree {
  reading_order: SemanticNode[];
  raw_ink_stroke_count?: number | undefined;
}

export interface VisibleWidget {
  node_id: string;
  bundle_id: string;
  title: string | null;
  html: string | null;
  html_hash?: number | null | undefined;
  state_json: string;
  has_snapshot?: boolean | undefined;
  snapshot_data_url: string | null;
  summary: string | null;
  error_message: string | null;
  screen_x: number;
  screen_y: number;
  screen_width: number;
  screen_height: number;
  rotation_rad: number;
  zoom: number;
  is_selected: boolean;
  is_interacting: boolean;
  is_paused?: boolean | undefined;
  untrusted?: boolean | undefined;
}

export interface PeerCursor {
  client_id: string;
  display_name: string;
  is_agent: boolean;
  client_kind?: ClientKind | undefined;
  screen_x: number | null;
  screen_y: number | null;
  tool: string;
  hue: number;
  selected_ids?: string[] | undefined;
  focused_node_id?: string | null | undefined;
}

export interface ImageAssetDescriptor {
  texture_id: number;
  kind: ImageAssetKind;
  node_id?: string | undefined;
  sha256?: string | undefined;
  mime?: string | undefined;
  page_index?: number | undefined;
  data_url?: string | undefined;
  data_url_hash?: number | undefined;
  world_width: number;
  world_height: number;
  target_px_w: number;
  target_px_h: number;
}

export interface BoardSummary {
  id: string;
  title: string;
  parent_folder_id: string | null;
  tags: string[];
  archived: boolean;
  server_seq: number;
  node_count: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface FolderSummary {
  id: string;
  name: string;
  parent_folder_id: string | null;
  sort_order: number;
  board_count: number;
  created_at_ms: number;
  updated_at_ms: number;
}

export interface BoardSearchHit {
  board_id: string;
  board_title: string;
  parent_folder_id: string | null;
  tags: string[];
  archived: boolean;
  snippet: string;
  rank: number;
}
