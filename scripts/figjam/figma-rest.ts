import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FigJamDump, FigJamNode, FigJamPaint, FigJamTextSegment } from "./types.ts";
import {
  IDENTITY_AFFINE,
  mulAffine,
  vectorNetworkToSvgPaths,
  type Affine2D,
  type RestVectorNetwork,
} from "./vector-network.ts";

interface RestPaint extends FigJamPaint {
  imageRef?: string;
}

interface RestTextStyle {
  fontSize?: number;
  fontWeight?: number;
  textAlignHorizontal?: string;
  textDecoration?: string;
  hyperlink?: { type?: string; url?: string };
}

export interface RestNode {
  id: string;
  type: string;
  name?: string;
  visible?: boolean;
  opacity?: number;
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
  size?: { x: number; y: number };
  relativeTransform?: Affine2D;
  rotation?: number;
  fills?: RestPaint[];
  strokes?: RestPaint[];
  strokeWeight?: number;
  cornerRadius?: number;
  sectionContentsHidden?: boolean;
  shapeType?: string;
  characters?: string;
  style?: RestTextStyle;
  characterStyleOverrides?: number[];
  styleOverrideTable?: Record<string, RestTextStyle>;
  vectorNetwork?: RestVectorNetwork;
  fillGeometry?: { path: string }[];
  strokeGeometry?: { path: string }[];
  connectorLineType?: string;
  connectorStart?: FigJamNode["connectorStart"];
  connectorEnd?: FigJamNode["connectorEnd"];
  connectorStartStrokeCap?: string;
  connectorEndStrokeCap?: string;
  children?: RestNode[];
}

const CONTAINER_TYPES = new Set(["SECTION", "GROUP", "FRAME"]);
const SKIP_SUBTREE_TYPES = new Set(["TABLE", "INSTANCE", "STAMP"]);

export function extractFileKeyFromUrl(url: string): string {
  const match = url.match(/figma\.com\/(?:board|file|design)\/([A-Za-z0-9]+)/);
  if (!match?.[1]) throw new Error(`Could not extract Figma file key from URL: ${url}`);
  return match[1];
}

function normalizePaints(paints?: RestPaint[]): FigJamPaint[] | undefined {
  if (!paints) return undefined;
  return paints.map((p) => (p.imageRef && !p.imageHash ? { ...p, imageHash: p.imageRef } : p));
}

function buildTextSegment(text: string, base: RestTextStyle, over: RestTextStyle): FigJamTextSegment {
  const deco = over.textDecoration ?? base.textDecoration;
  const url = over.hyperlink?.url ?? base.hyperlink?.url;
  return {
    text,
    fontSize: over.fontSize ?? base.fontSize,
    fontWeight: over.fontWeight ?? base.fontWeight,
    ...(deco === "STRIKETHROUGH" ? { strikethrough: true } : {}),
    ...(url ? { hyperlink: url } : {}),
  };
}

function sliceOverrideRuns(length: number, overrides: number[]): { start: number; end: number; key: number }[] {
  const runs: { start: number; end: number; key: number }[] = [];
  let start = 0;
  let curKey = overrides[0] ?? 0;
  for (let i = 1; i <= length; i++) {
    const nextKey = i < length ? (overrides[i] ?? 0) : -1;
    if (nextKey === curKey) continue;
    runs.push({ start, end: i, key: curKey });
    start = i;
    curKey = nextKey;
  }
  return runs;
}

function extractRestTextSegments(node: RestNode): FigJamTextSegment[] | undefined {
  const chars = node.characters;
  const overrides = node.characterStyleOverrides;
  const table = node.styleOverrideTable;
  if (!chars || !overrides?.length || !table) return undefined;
  const base = node.style ?? {};
  return sliceOverrideRuns(chars.length, overrides).map((r) =>
    buildTextSegment(chars.slice(r.start, r.end), base, table[String(r.key)] ?? {}),
  );
}

function extractVectorPaths(node: RestNode, worldMat: Affine2D, box: { x: number; y: number }) {
  if (node.vectorNetwork) {
    const netPaths = vectorNetworkToSvgPaths(node.vectorNetwork, node.size, worldMat, box);
    if (netPaths.length > 0) return { vectorPaths: netPaths, bakedTransform: true };
  }
  const geom = (node.fillGeometry?.length ? node.fillGeometry : (node.strokeGeometry ?? [])).map((g) => ({
    data: g.path,
  }));
  return { vectorPaths: geom.length > 0 ? geom : undefined, bakedTransform: false };
}

function toFigJamNode(node: RestNode, parentId: string | null, worldMat: Affine2D): FigJamNode | null {
  const box = node.absoluteBoundingBox;
  if (!box) return null;
  const isVec = node.type === "VECTOR" || node.type === "HIGHLIGHT";
  const vec = isVec ? extractVectorPaths(node, worldMat, box) : { vectorPaths: undefined, bakedTransform: false };
  const rotationDeg = vec.bakedTransform ? 0 : node.rotation ? (-node.rotation * 180) / Math.PI : 0;
  return {
    id: node.id,
    type: node.type,
    name: node.name,
    parentId,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    rotationDeg,
    visible: node.visible,
    opacity: node.opacity,
    fills: normalizePaints(node.fills),
    strokes: normalizePaints(node.strokes),
    strokeWeight: node.strokeWeight,
    cornerRadius: node.cornerRadius,
    sectionContentsHidden: node.sectionContentsHidden,
    shapeType: node.shapeType,
    characters: node.characters,
    fontSize: node.style?.fontSize,
    textAlignHorizontal: node.style?.textAlignHorizontal,
    textSegments: extractRestTextSegments(node),
    vectorPaths: vec.vectorPaths,
    connectorLineType: node.connectorLineType,
    connectorStart: node.connectorStart,
    connectorEnd: node.connectorEnd,
    connectorStartStrokeCap: node.connectorStartStrokeCap,
    connectorEndStrokeCap: node.connectorEndStrokeCap,
  };
}

function flattenRestTree(node: RestNode, parentId: string | null, parentMat: Affine2D, out: FigJamNode[]): void {
  const worldMat = node.relativeTransform ? mulAffine(parentMat, node.relativeTransform) : parentMat;
  const converted = toFigJamNode(node, parentId, worldMat);
  if (converted) out.push(converted);
  if (SKIP_SUBTREE_TYPES.has(node.type)) return;
  const nextParent = CONTAINER_TYPES.has(node.type) ? node.id : parentId;
  for (const child of node.children ?? []) flattenRestTree(child, nextParent, worldMat, out);
}

/** Convert a raw Figma REST `/v1/files/:key?geometry=paths` JSON payload into a normalized `FigJamDump`. */
export function convertRestFileToDump(
  fileKey: string,
  fileData: { name?: string; document: { children?: RestNode[] } },
): FigJamDump {
  const page = fileData.document.children?.[0];
  const nodes: FigJamNode[] = [];
  for (const child of page?.children ?? []) flattenRestTree(child, null, IDENTITY_AFFINE, nodes);
  return { fileKey, title: fileData.name ?? `FigJam ${fileKey}`, nodes };
}

async function downloadRestImages(
  fileKey: string,
  headers: Record<string, string>,
  assetsDir: string,
): Promise<Map<string, string>> {
  const fileByHash = new Map<string, string>();
  const imgRes = await fetch(`https://api.figma.com/v1/files/${fileKey}/images`, { headers });
  if (!imgRes.ok) return fileByHash;
  const imgData = (await imgRes.json()) as { meta?: { images?: Record<string, string> } };
  await mkdir(assetsDir, { recursive: true });
  for (const [hash, signedUrl] of Object.entries(imgData.meta?.images ?? {})) {
    if (!signedUrl) continue;
    const dl = await fetch(signedUrl);
    if (!dl.ok) continue;
    const filename = `${hash}.bin`;
    await writeFile(join(assetsDir, filename), Buffer.from(await dl.arrayBuffer()));
    fileByHash.set(hash, filename);
  }
  return fileByHash;
}

/** Fetch a FigJam board directly via Figma REST API (`FIGMA_TOKEN`) and download referenced images. */
export async function fetchFigJamViaRest(
  fileKey: string,
  token: string,
  assetsDir: string,
): Promise<{ dump: FigJamDump; fileByHash: Map<string, string> }> {
  const headers = { "X-Figma-Token": token };
  const fileRes = await fetch(`https://api.figma.com/v1/files/${fileKey}?geometry=paths`, { headers });
  if (!fileRes.ok) throw new Error(`Figma REST /files failed (${fileRes.status}): ${await fileRes.text()}`);
  const fileData = (await fileRes.json()) as { name?: string; document: { children?: RestNode[] } };
  const dump = convertRestFileToDump(fileKey, fileData);
  const fileByHash = await downloadRestImages(fileKey, headers, assetsDir);
  return { dump, fileByHash };
}
