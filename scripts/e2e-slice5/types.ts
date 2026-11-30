import { type TestContext, type Tier } from "../e2e-types.ts";

export const SLICE5_FEATURES = [
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
  "F13",
] as const;

export type Slice5FeatureId = (typeof SLICE5_FEATURES)[number];

export interface Slice5TestCase {
  id: string;
  tier: Tier;
  features: readonly Slice5FeatureId[];
  title: string;
  smoke: boolean;
  run: (ctx: TestContext) => Promise<void>;
}

export interface InspectRun {
  left: number;
  top: number;
  right: number;
  bottom: number;
  kind: string;
  text: string;
}

export interface InspectCard {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  rotationRad: number;
  chrome: string;
  font: string;
  isEditing: boolean;
  isLocked: boolean;
  runs: InspectRun[];
}

export interface InspectSection {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  title: string;
  pillLeft: number;
  pillTop: number;
  pillWidth: number;
  pillHeight: number;
  isEditing: boolean;
}

export interface InspectConnector {
  id: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  label: string;
  labelLeft?: number;
  labelTop?: number;
  labelWidth?: number;
  labelHeight?: number;
  isEditing: boolean;
}

export interface InspectPoint {
  x: number;
  y: number;
}

export interface InspectRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface InspectSelection {
  box?: InspectRect & { rotationRad: number };
  handles: { kind: string; x: number; y: number }[];
  rotateHandle?: InspectPoint;
  hoverBox?: InspectRect;
  marquee?: InspectRect;
  lassoPoints: InspectPoint[];
  snapGuides: { axis: string; pos: number }[];
  connectorHandles: { kind: string; x: number; y: number }[];
  connectorSnapPoint?: InspectPoint;
}

export interface InspectMedia {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  kind: string;
  sha256: string;
  pageIndex?: number;
  isLocked: boolean;
  status: string;
}

export interface InspectWidget {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  active: boolean;
  hasSnapshot: boolean;
  status: string;
}

export interface InspectPeer {
  peerId: string;
  name: string;
  x: number;
  y: number;
}

export interface CanvasViewportInspection {
  viewport: { width: number; height: number; dpr: number };
  camera: { x: number; y: number; zoom: number };
  fontGeneration: number;
  cards: InspectCard[];
  sections: InspectSection[];
  connectors: InspectConnector[];
  selection: InspectSelection;
  media: InspectMedia[];
  widgets: InspectWidget[];
  peers: InspectPeer[];
}

export function isSlice5FeatureId(val: string): val is Slice5FeatureId {
  return (SLICE5_FEATURES as readonly string[]).includes(val);
}
