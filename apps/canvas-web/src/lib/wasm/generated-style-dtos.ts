// AUTO-GENERATED from crates/canvas-client/dtos.json by scripts/gen-canvas-bindings.ts.
// Do not edit manually; run `node scripts/gen-canvas-bindings.ts`.

import type { OklchColor } from "../color.ts";

type CardChrome = "card" | "loose";

export type CardShape = "rect" | "ellipse" | "diamond";

export type TextSizing = "auto_height" | "auto_width" | "fixed";

export type TextAlign = "left" | "center" | "right";

export type TextVerticalAlign = "top" | "middle" | "bottom";

export type TextFont = "serif" | "sans" | "rounded" | "sketch" | "mono";

export type ConnectorCap = "none" | "arrow";

export type ConnectorRouting = "elbow" | "straight";

export type MediaFrame = "none" | "subtle" | "photo";

export type LinkUnfurlSize = "small" | "big";

interface CardStroke {
  color: OklchColor;
  width: number;
}

export interface CardStyle {
  chrome: CardChrome;
  sizing: TextSizing;
  align: TextAlign;
  vertical_align?: TextVerticalAlign | undefined;
  font: TextFont;
  base_font_size: number;
  text_color?: OklchColor | null | undefined;
  shape?: CardShape | undefined;
  stroke?: CardStroke | null | undefined;
}

export interface CardStyleView {
  fill: OklchColor | null;
  shape: CardShape | null;
  vertical_align: TextVerticalAlign | null;
  stroke_color: OklchColor | null;
  stroke_width: number | null;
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

export interface SectionStyleView {
  fill: OklchColor | null;
  is_hidden: boolean | null;
}

export interface ConnectorStyleView {
  color: OklchColor | null;
  width: number | null;
  start_cap: ConnectorCap | null;
  end_cap: ConnectorCap | null;
  routing: ConnectorRouting | null;
}

export interface MediaStyleView {
  frame: MediaFrame | null;
  is_cropped: boolean | null;
  is_cropping: boolean;
}

export interface LinkUnfurlStyleView {
  size: LinkUnfurlSize | null;
}
