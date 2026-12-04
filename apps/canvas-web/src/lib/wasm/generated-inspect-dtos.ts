// AUTO-GENERATED from crates/canvas-client/dtos.json by scripts/gen-canvas-bindings.ts.
// Do not edit manually; run `node scripts/gen-canvas-bindings.ts`.

type InspectRunKind = "prose" | "heading" | "code" | "math" | "math_fallback";

type InspectCardChrome = "card" | "loose";

type InspectTextFont = "serif" | "sans" | "rounded" | "sketch" | "mono";

type InspectResizeHandle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

interface ViewportInspection {
  width: number;
  height: number;
  dpr: number;
}

interface CameraInspection {
  x: number;
  y: number;
  zoom: number;
}

interface CardRunInspection {
  left: number;
  top: number;
  right: number;
  bottom: number;
  kind: InspectRunKind;
  text: string;
}

interface CardInspection {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
  rotationRad: number;
  chrome: InspectCardChrome;
  font: InspectTextFont;
  isEditing: boolean;
  isLocked: boolean;
  runs: CardRunInspection[];
}

interface SectionInspection {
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

interface ConnectorInspection {
  id: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  label: string;
  labelLeft?: number | undefined;
  labelTop?: number | undefined;
  labelWidth?: number | undefined;
  labelHeight?: number | undefined;
  isEditing: boolean;
}

interface SelectionBoxInspection {
  left: number;
  top: number;
  width: number;
  height: number;
  rotationRad: number;
}

interface RectInspection {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface PointInspection {
  x: number;
  y: number;
}

interface PointHandleInspection {
  kind: InspectResizeHandle;
  x: number;
  y: number;
}

interface SnapGuideInspection {
  axis: "x" | "y" | "gap_x" | "gap_y";
  pos: number;
}

interface ConnectorHandleInspection {
  kind: "start" | "end";
  x: number;
  y: number;
  bound?: boolean | undefined;
}

interface SelectionInspection {
  selectedCount?: number | undefined;
  selectedIds?: string[] | undefined;
  box?: SelectionBoxInspection | undefined;
  handles: PointHandleInspection[];
  rotateHandle?: PointInspection | undefined;
  hoverBox?: RectInspection | undefined;
  marquee?: RectInspection | undefined;
  lassoPoints: PointInspection[];
  snapGuides: SnapGuideInspection[];
  connectorHandles: ConnectorHandleInspection[];
  connectorSnapPoint?: PointInspection | undefined;
}

interface MediaInspection {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  kind: "image" | "pdf_page";
  sha256: string;
  pageIndex?: number | undefined;
  isLocked: boolean;
  status: string;
}

interface WidgetInspection {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
  active: boolean;
  hasSnapshot: boolean;
  status: "error" | "snapshot" | "preview";
}

interface PeerInspection {
  peerId: string;
  name: string;
  x: number;
  y: number;
}

export interface CanvasViewportInspection {
  viewport: ViewportInspection;
  camera: CameraInspection;
  fontGeneration: number;
  cards: CardInspection[];
  sections: SectionInspection[];
  connectors: ConnectorInspection[];
  selection: SelectionInspection;
  media: MediaInspection[];
  widgets: WidgetInspection[];
  peers: PeerInspection[];
}
