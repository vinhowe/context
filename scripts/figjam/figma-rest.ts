import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { FigJamDump, FigJamNode, FigJamPaint } from "./types.ts";

interface RestNode {
  id: string;
  type: string;
  name?: string;
  visible?: boolean;
  opacity?: number;
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number };
  rotation?: number;
  fills?: FigJamPaint[];
  strokes?: FigJamPaint[];
  strokeWeight?: number;
  cornerRadius?: number;
  sectionContentsHidden?: boolean;
  shapeType?: string;
  characters?: string;
  style?: { fontSize?: number; textAlignHorizontal?: string };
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

export function extractFileKeyFromUrl(url: string): string {
  const match = url.match(/figma\.com\/(?:board|file|design)\/([A-Za-z0-9]+)/);
  if (!match?.[1]) throw new Error(`Could not extract Figma file key from URL: ${url}`);
  return match[1];
}

function toFigJamNode(node: RestNode, parentId: string | null): FigJamNode | null {
  const box = node.absoluteBoundingBox;
  if (!box) return null;
  const geom = (node.strokeGeometry ?? node.fillGeometry ?? []).map((g) => ({ data: g.path }));
  return {
    id: node.id,
    type: node.type,
    name: node.name,
    parentId,
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    rotationDeg: node.rotation ? (-node.rotation * 180) / Math.PI : 0,
    visible: node.visible,
    opacity: node.opacity,
    fills: node.fills,
    strokes: node.strokes,
    strokeWeight: node.strokeWeight,
    cornerRadius: node.cornerRadius,
    sectionContentsHidden: node.sectionContentsHidden,
    shapeType: node.shapeType,
    characters: node.characters,
    fontSize: node.style?.fontSize,
    textAlignHorizontal: node.style?.textAlignHorizontal,
    vectorPaths: geom.length > 0 ? geom : undefined,
    connectorLineType: node.connectorLineType,
    connectorStart: node.connectorStart,
    connectorEnd: node.connectorEnd,
    connectorStartStrokeCap: node.connectorStartStrokeCap,
    connectorEndStrokeCap: node.connectorEndStrokeCap,
  };
}

function flattenRestTree(node: RestNode, parentId: string | null, out: FigJamNode[]): void {
  const converted = toFigJamNode(node, parentId);
  if (converted) out.push(converted);
  const nextParent = CONTAINER_TYPES.has(node.type) ? node.id : parentId;
  for (const child of node.children ?? []) flattenRestTree(child, nextParent, out);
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
  const page = fileData.document.children?.[0];
  const nodes: FigJamNode[] = [];
  for (const child of page?.children ?? []) flattenRestTree(child, null, nodes);
  const fileByHash = await downloadRestImages(fileKey, headers, assetsDir);
  return { dump: { fileKey, title: fileData.name ?? `FigJam ${fileKey}`, nodes }, fileByHash };
}
