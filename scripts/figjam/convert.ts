import {
  DEFAULT_INK_COLOR,
  TRANSPARENT_FILL,
  adaptInkColor,
  convertSectionFill,
  firstVisibleSolid,
  hasWhitePhotoBorder,
  isNeutralDark,
  snapToCardFillPreset,
  srgbToOklch,
} from "./colors.ts";
import { encodeInkPolyline, vectorPathsToInkPolylines } from "./svg-path.ts";
import { convertRichTextToMarkdown } from "./text.ts";
import type {
  CanvasNodeJson,
  ConvertedBoard,
  FigJamConnectorEndpoint,
  FigJamDump,
  FigJamNode,
  FigJamPaint,
  OklchColor,
  UploadedBlob,
} from "./types.ts";

const IGNORED_TYPES = new Set(["TABLE", "TABLE_CELL", "INSTANCE", "STAMP", "SLICE"]);

function toCanvasId(figId: string): string {
  return `fj_${figId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

function makeZOrder(idx: number): string {
  return `a${String(idx).padStart(7, "0")}`;
}

function toAlign(raw?: string): "left" | "center" | "right" {
  if (raw === "CENTER") return "center";
  if (raw === "RIGHT") return "right";
  return "left";
}

function toCardShape(shapeType?: string): "rect" | "ellipse" | "diamond" {
  if (shapeType === "ELLIPSE") return "ellipse";
  if (shapeType === "DIAMOND") return "diamond";
  return "rect";
}

function toCap(cap?: string): "none" | "arrow" {
  return cap && cap !== "NONE" ? "arrow" : "none";
}

function extractCropRect(paint: FigJamPaint): { x: number; y: number; width: number; height: number } | undefined {
  if (paint.scaleMode !== "CROP" || !paint.imageTransform) return undefined;
  const [r0, r1] = paint.imageTransform;
  const corners: [number, number][] = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ];
  const us = corners.map(([u, v]) => r0[0] * u + r0[1] * v + r0[2]);
  const vs = corners.map(([u, v]) => r1[0] * u + r1[1] * v + r1[2]);
  const x = Math.max(0, Math.min(0.99, Math.min(...us)));
  const y = Math.max(0, Math.min(0.99, Math.min(...vs)));
  const width = Math.max(0.01, Math.min(1 - x, Math.max(...us) - x));
  const height = Math.max(0.01, Math.min(1 - y, Math.max(...vs) - y));
  return x < 1e-3 && y < 1e-3 && width > 0.998 && height > 0.998 ? undefined : { x, y, width, height };
}

function mapMagnet(magnet?: string | null): { x: number; y: number; mode: "auto" | "fixed" } {
  const table: Record<string, { x: number; y: number; mode: "fixed" }> = {
    TOP: { x: 0.5, y: 0, mode: "fixed" },
    BOTTOM: { x: 0.5, y: 1, mode: "fixed" },
    LEFT: { x: 0, y: 0.5, mode: "fixed" },
    RIGHT: { x: 1, y: 0.5, mode: "fixed" },
  };
  return (magnet ? table[magnet] : undefined) ?? { x: 0.5, y: 0.5, mode: "auto" };
}

function mapConnectorEndpoint(
  ep: FigJamConnectorEndpoint | null | undefined,
  fallbackPos: { x: number; y: number },
  validNodeIds: Set<string>,
  originOffset: { x: number; y: number },
): Record<string, unknown> {
  if (ep?.endpointNodeId) {
    const mappedId = toCanvasId(ep.endpointNodeId);
    if (validNodeIds.has(mappedId)) {
      const m = mapMagnet(ep.magnet);
      return { kind: "bound", node_id: mappedId, anchor: { x: m.x, y: m.y }, mode: m.mode };
    }
  }
  const pos = ep?.position ? { x: ep.position.x - originOffset.x, y: ep.position.y - originOffset.y } : fallbackPos;
  return { kind: "free", pos };
}

interface ConvertContext {
  originOffset: { x: number; y: number };
  blobs: Map<string, UploadedBlob>;
  favicons: Map<string, UploadedBlob>;
  referencedParents: Set<string>;
  validParentIds: Set<string>;
  nodes: CanvasNodeJson[];
  cardTexts: { nodeId: string; text: string }[];
  linkHosts: Set<string>;
  stats: Record<string, number>;
  zSeq: number;
}

function bumpStat(stats: Record<string, number>, key: string): void {
  stats[key] = (stats[key] ?? 0) + 1;
}

function extractUrlHost(raw: string): string | null {
  try {
    return new URL(raw).hostname.toLowerCase() || null;
  } catch {
    return null;
  }
}

function shiftedBounds(n: FigJamNode, offset: { x: number; y: number }, minSize: number) {
  return {
    x: n.x - offset.x,
    y: n.y - offset.y,
    width: Math.max(minSize, n.width),
    height: Math.max(minSize, n.height),
  };
}

function resolveCardStroke(n: FigJamNode, isLoose: boolean): { color: OklchColor; width: number } | undefined {
  if (isLoose || (n.strokeWeight ?? 0) <= 0) return undefined;
  const solid = firstVisibleSolid(n.strokes);
  if (!solid) return undefined;
  return { color: adaptInkColor(solid.color, solid.opacity), width: Math.max(1, Math.min(12, n.strokeWeight ?? 2)) };
}

function recordLinkHosts(n: FigJamNode, linkHosts: Set<string>): void {
  for (const seg of n.textSegments ?? []) {
    const host = seg.hyperlink ? extractUrlHost(seg.hyperlink) : null;
    if (host) linkHosts.add(host);
  }
}

function buildCardStyle(n: FigJamNode, baseFontSize: number): Record<string, unknown> {
  const isLoose = n.type === "TEXT";
  const stroke = resolveCardStroke(n, isLoose);
  const textSolid = isLoose ? firstVisibleSolid(n.fills) : null;
  const textColor = textSolid ? srgbToOklch(textSolid.color, 1) : null;
  const style: Record<string, unknown> = {
    chrome: isLoose ? "loose" : "card",
    sizing: isLoose ? "auto_height" : "fixed",
    align: toAlign(n.textAlignHorizontal),
    font: "sans",
    base_font_size: baseFontSize,
    shape: n.type === "SHAPE_WITH_TEXT" ? toCardShape(n.shapeType) : "rect",
  };
  if (textColor && !isNeutralDark(textColor)) style.text_color = textColor;
  if (stroke) style.stroke = stroke;
  return style;
}

function convertCardLike(n: FigJamNode, parent: string | null, ctx: ConvertContext): void {
  const id = toCanvasId(n.id);
  const { markdown, baseFontSize } = convertRichTextToMarkdown(n);
  const isLoose = n.type === "TEXT";
  ctx.nodes.push({
    id,
    parent,
    bounds: shiftedBounds(n, ctx.originOffset, 24),
    rotation_rad: ((n.rotationDeg ?? 0) * Math.PI) / 180,
    z_order: makeZOrder(ctx.zSeq++),
    kind: {
      type: "card",
      text_key: id,
      fill: isLoose ? TRANSPARENT_FILL : snapToCardFillPreset(n.fills),
      style: buildCardStyle(n, baseFontSize),
    },
  });
  if (markdown.length > 0) ctx.cardTexts.push({ nodeId: id, text: markdown });
  recordLinkHosts(n, ctx.linkHosts);
  bumpStat(ctx.stats, isLoose ? "text" : n.type === "STICKY" ? "sticky" : "shape");
}

function resolveInkBrush(n: FigJamNode): { color: OklchColor; baseWidth: number; isHighlight: boolean } {
  const isHighlight = n.type === "HIGHLIGHT";
  const solid = firstVisibleSolid(n.strokes) ?? firstVisibleSolid(n.fills);
  const alpha = isHighlight ? 0.55 : Math.max(0.1, Math.min(1, (solid?.opacity ?? 1) * (n.opacity ?? 1)));
  const color = solid ? adaptInkColor(solid.color, alpha) : { ...DEFAULT_INK_COLOR, a: alpha };
  const baseWidth = Math.max(1, Math.min(64, n.strokeWeight ?? (isHighlight ? 24 : 4)));
  return { color, baseWidth, isHighlight };
}

function convertInkNode(n: FigJamNode, parent: string | null, ctx: ConvertContext): void {
  const paths = n.vectorPaths ?? [];
  if (paths.length === 0) {
    bumpStat(ctx.stats, "skipped_empty_vector");
    return;
  }
  const { color, baseWidth, isHighlight } = resolveInkBrush(n);
  const polylines = vectorPathsToInkPolylines(paths, {
    x: n.x - ctx.originOffset.x,
    y: n.y - ctx.originOffset.y,
    width: n.width,
    height: n.height,
    rotationRad: ((n.rotationDeg ?? 0) * Math.PI) / 180,
  });
  polylines.forEach((pts, i) => {
    if (pts.length === 0) return;
    const encoded = encodeInkPolyline(pts, baseWidth);
    const id = polylines.length === 1 ? toCanvasId(n.id) : `${toCanvasId(n.id)}_${i}`;
    ctx.nodes.push({
      id,
      parent,
      bounds: encoded.bounds,
      rotation_rad: 0,
      z_order: makeZOrder(ctx.zSeq++),
      kind: {
        type: "ink",
        origin: encoded.origin,
        base_width: baseWidth,
        color,
        created_at_ms: 0,
        points: encoded.deltas,
      },
    });
    bumpStat(ctx.stats, isHighlight ? "highlight" : "ink");
  });
}

function convertMediaNode(n: FigJamNode, parent: string | null, ctx: ConvertContext): void {
  const imgPaint = (n.fills ?? []).find((f) => f.visible !== false && f.type === "IMAGE" && f.imageHash);
  const blob = imgPaint?.imageHash ? ctx.blobs.get(imgPaint.imageHash) : undefined;
  if (!imgPaint || !blob) {
    bumpStat(ctx.stats, "skipped_missing_image");
    return;
  }
  const crop = extractCropRect(imgPaint);
  const frame = hasWhitePhotoBorder(n.strokes, n.strokeWeight) ? "photo" : "none";
  ctx.nodes.push({
    id: toCanvasId(n.id),
    parent,
    bounds: shiftedBounds(n, ctx.originOffset, 4),
    rotation_rad: ((n.rotationDeg ?? 0) * Math.PI) / 180,
    z_order: makeZOrder(ctx.zSeq++),
    kind: {
      type: "media",
      source: { kind: "image", blob: blob.sha256, mime: blob.mime },
      is_locked: false,
      ...(crop ? { crop } : {}),
      frame,
    },
  });
  bumpStat(ctx.stats, "media");
}

function buildLinkUnfurlKind(url: string, n: FigJamNode, fav?: UploadedBlob): Record<string, unknown> {
  const kind: Record<string, unknown> = { type: "link_unfurl", url };
  const meta = n.linkUnfurlData;
  if (meta?.title) kind.title = meta.title;
  if (meta?.description) kind.description = meta.description;
  if (meta?.provider) kind.provider = meta.provider;
  if (fav) {
    kind.favicon_blob = fav.sha256;
    kind.favicon_mime = fav.mime;
  }
  return kind;
}

function convertLinkUnfurlNode(n: FigJamNode, parent: string | null, ctx: ConvertContext): void {
  const url = n.linkUnfurlData?.url?.trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    bumpStat(ctx.stats, "skipped_invalid_unfurl");
    return;
  }
  const host = extractUrlHost(url);
  if (host) ctx.linkHosts.add(host);
  ctx.nodes.push({
    id: toCanvasId(n.id),
    parent,
    bounds: {
      x: n.x - ctx.originOffset.x,
      y: n.y - ctx.originOffset.y,
      width: Math.max(160, n.width),
      height: Math.max(72, n.height),
    },
    rotation_rad: ((n.rotationDeg ?? 0) * Math.PI) / 180,
    z_order: makeZOrder(ctx.zSeq++),
    kind: buildLinkUnfurlKind(url, n, host ? ctx.favicons.get(host) : undefined),
  });
  bumpStat(ctx.stats, "link_unfurl");
}

function convertContainerNode(n: FigJamNode, parent: string | null, ctx: ConvertContext): void {
  const isGroup = n.type === "GROUP";
  if (isGroup && !ctx.referencedParents.has(n.id)) {
    bumpStat(ctx.stats, "skipped_empty_group");
    return;
  }
  const id = toCanvasId(n.id);
  ctx.nodes.push({
    id,
    parent,
    bounds: shiftedBounds(n, ctx.originOffset, isGroup ? 1 : 60),
    rotation_rad: 0,
    z_order: makeZOrder(ctx.zSeq++),
    kind: isGroup
      ? { type: "group" }
      : {
          type: "section",
          title: (n.name ?? "Section").trim() || "Section",
          fill: convertSectionFill(n.fills),
          is_hidden: n.sectionContentsHidden === true,
        },
  });
  ctx.validParentIds.add(id);
  bumpStat(ctx.stats, isGroup ? "group" : n.type === "FRAME" ? "frame_as_section" : "section");
}

const NODE_CONVERTERS: Record<string, (n: FigJamNode, parent: string | null, ctx: ConvertContext) => void> = {
  SECTION: convertContainerNode,
  FRAME: convertContainerNode,
  GROUP: convertContainerNode,
  STICKY: convertCardLike,
  SHAPE_WITH_TEXT: convertCardLike,
  TEXT: convertCardLike,
  VECTOR: convertInkNode,
  HIGHLIGHT: convertInkNode,
  RECTANGLE: convertMediaNode,
  LINK_UNFURL: convertLinkUnfurlNode,
};

function convertNonConnectorNode(n: FigJamNode, ctx: ConvertContext): void {
  const parent = n.parentId && ctx.validParentIds.has(toCanvasId(n.parentId)) ? toCanvasId(n.parentId) : null;
  const handler = NODE_CONVERTERS[n.type];
  if (handler) handler(n, parent, ctx);
  else bumpStat(ctx.stats, `ignored_${n.type.toLowerCase()}`);
}

function convertConnectorNode(n: FigJamNode, validIds: Set<string>, ctx: ConvertContext): void {
  const parent = n.parentId && ctx.validParentIds.has(toCanvasId(n.parentId)) ? toCanvasId(n.parentId) : null;
  const x = n.x - ctx.originOffset.x;
  const y = n.y - ctx.originOffset.y;
  const start = mapConnectorEndpoint(n.connectorStart, { x, y }, validIds, ctx.originOffset);
  const end = mapConnectorEndpoint(
    n.connectorEnd,
    { x: x + Math.max(20, n.width), y: y + Math.max(20, n.height) },
    validIds,
    ctx.originOffset,
  );
  const solid = firstVisibleSolid(n.strokes);
  const routing = n.connectorLineType === "STRAIGHT" ? "straight" : "elbow";
  const trimmedLabel = n.characters?.trim() ?? "";
  const label = trimmedLabel.length > 0 ? trimmedLabel : undefined;

  ctx.nodes.push({
    id: toCanvasId(n.id),
    parent,
    bounds: { x, y, width: Math.max(4, n.width), height: Math.max(4, n.height) },
    rotation_rad: 0,
    z_order: makeZOrder(ctx.zSeq++),
    kind: {
      type: "connector",
      start,
      end,
      color: solid ? adaptInkColor(solid.color, 1) : DEFAULT_INK_COLOR,
      width: Math.max(1, Math.min(12, n.strokeWeight ?? 2.5)),
      start_cap: toCap(n.connectorStartStrokeCap),
      end_cap: toCap(n.connectorEndStrokeCap),
      routing,
      ...(label ? { label } : {}),
    },
  });
  bumpStat(ctx.stats, `connector_${routing}`);
}

function computeOriginOffset(nodes: FigJamNode[]): { x: number; y: number } {
  let minX = Infinity;
  let minY = Infinity;
  for (const n of nodes) {
    if (n.visible === false || IGNORED_TYPES.has(n.type)) continue;
    if (Number.isFinite(n.x) && Number.isFinite(n.y)) {
      minX = Math.min(minX, n.x);
      minY = Math.min(minY, n.y);
    }
  }
  return Number.isFinite(minX) && Number.isFinite(minY) ? { x: minX, y: minY } : { x: 0, y: 0 };
}

/** Convert a normalized `FigJamDump` into Canvas scene nodes, card Markdown bodies, and host list. */
export function convertFigJamDump(
  dump: FigJamDump,
  blobs: Map<string, UploadedBlob>,
  favicons: Map<string, UploadedBlob>,
): ConvertedBoard {
  const referencedParents = new Set<string>();
  for (const n of dump.nodes) {
    if (n.visible !== false && !IGNORED_TYPES.has(n.type) && n.parentId) {
      referencedParents.add(n.parentId);
    }
  }
  const ctx: ConvertContext = {
    originOffset: computeOriginOffset(dump.nodes),
    blobs,
    favicons,
    referencedParents,
    validParentIds: new Set<string>(),
    nodes: [],
    cardTexts: [],
    linkHosts: new Set<string>(),
    stats: {},
    zSeq: 1,
  };

  const connectors: FigJamNode[] = [];
  for (const n of dump.nodes) {
    if (n.visible === false) {
      bumpStat(ctx.stats, "skipped_invisible");
    } else if (IGNORED_TYPES.has(n.type)) {
      bumpStat(ctx.stats, `ignored_${n.type.toLowerCase()}`);
    } else if (n.type === "CONNECTOR") {
      connectors.push(n);
    } else {
      convertNonConnectorNode(n, ctx);
    }
  }

  const validIds = new Set(ctx.nodes.map((node) => node.id));
  for (const conn of connectors) convertConnectorNode(conn, validIds, ctx);

  return { nodes: ctx.nodes, cardTexts: ctx.cardTexts, linkHosts: [...ctx.linkHosts], stats: ctx.stats };
}
