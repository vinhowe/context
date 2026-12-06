export interface FigJamColor {
  r: number;
  g: number;
  b: number;
  a?: number;
}

export interface FigJamPaint {
  type: string;
  visible?: boolean;
  opacity?: number;
  color?: FigJamColor;
  imageHash?: string | null;
  scaleMode?: string;
  imageTransform?: [[number, number, number], [number, number, number]] | null;
}

export interface FigJamTextSegment {
  text: string;
  fontSize?: number;
  fontWeight?: number;
  italic?: boolean;
  strikethrough?: boolean;
  hyperlink?: string | null;
  listType?: "NONE" | "ORDERED" | "UNORDERED";
}

export interface FigJamConnectorEndpoint {
  endpointNodeId?: string | null;
  magnet?: string | null;
  position?: { x: number; y: number } | null;
}

export interface FigJamVectorPath {
  data: string;
  windingRule?: string;
}

export interface FigJamNode {
  id: string;
  type: string;
  name?: string;
  parentId?: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
  rotationDeg?: number;
  visible?: boolean;
  opacity?: number;
  fills?: FigJamPaint[];
  strokes?: FigJamPaint[];
  strokeWeight?: number;
  cornerRadius?: number;
  sectionContentsHidden?: boolean;
  shapeType?: string;
  characters?: string;
  textAlignHorizontal?: string;
  fontSize?: number;
  textSegments?: FigJamTextSegment[];
  vectorPaths?: FigJamVectorPath[];
  connectorLineType?: string;
  connectorStart?: FigJamConnectorEndpoint | null;
  connectorEnd?: FigJamConnectorEndpoint | null;
  connectorStartStrokeCap?: string;
  connectorEndStrokeCap?: string;
  linkUnfurlData?: {
    url?: string;
    title?: string;
    description?: string;
    provider?: string;
  } | null;
}

export interface FigJamDump {
  fileKey?: string;
  title: string;
  nodes: FigJamNode[];
}

export interface OklchColor {
  l: number;
  c: number;
  h: number;
  a: number;
}

export interface UploadedBlob {
  sha256: string;
  mime: string;
}

export interface CanvasNodeJson {
  id: string;
  parent: string | null;
  bounds: { x: number; y: number; width: number; height: number };
  rotation_rad: number;
  z_order: string;
  kind: Record<string, unknown>;
  extra?: Record<string, unknown>;
}

export interface ConvertedBoard {
  nodes: CanvasNodeJson[];
  cardTexts: { nodeId: string; text: string }[];
  linkHosts: string[];
  stats: Record<string, number>;
}
