import { DEFAULT_INK_COLOR, adaptInkColor, firstVisibleSolid } from "./colors.ts";
import type { CanvasNodeJson, FigJamConnectorEndpoint, FigJamNode } from "./types.ts";

function toCap(cap?: string): "none" | "arrow" {
  return cap && cap !== "NONE" ? "arrow" : "none";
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

function normalizedInsideBox(pos: { x: number; y: number }, target: FigJamNode): { x: number; y: number } | null {
  if (target.width <= 0 || target.height <= 0) return null;
  const ax = pos.x / target.width;
  const ay = pos.y / target.height;
  return ax >= 0 && ax <= 1 && ay >= 0 && ay <= 1 ? { x: ax, y: ay } : null;
}

export interface ConnectorResolveEnv {
  originOffset: { x: number; y: number };
  rawNodesById: Map<string, FigJamNode>;
  validIds: Set<string>;
  toCanvasId: (figId: string) => string;
}

function mapBoundPosition(
  pos: { x: number; y: number },
  target: FigJamNode,
  env: ConnectorResolveEnv,
): Record<string, unknown> {
  const mappedId = env.toCanvasId(target.id);
  const anchor = env.validIds.has(mappedId) ? normalizedInsideBox(pos, target) : null;
  if (anchor) return { kind: "bound", node_id: mappedId, anchor, mode: "fixed" };
  return {
    kind: "free",
    pos: { x: target.x + pos.x - env.originOffset.x, y: target.y + pos.y - env.originOffset.y },
  };
}

function mapConnectorEndpoint(
  ep: FigJamConnectorEndpoint | null | undefined,
  fallbackPos: { x: number; y: number },
  env: ConnectorResolveEnv,
): Record<string, unknown> {
  if (ep?.endpointNodeId) {
    const target = env.rawNodesById.get(ep.endpointNodeId);
    if (ep.position && target) return mapBoundPosition(ep.position, target, env);
    const mappedId = env.toCanvasId(ep.endpointNodeId);
    if (env.validIds.has(mappedId)) {
      const m = mapMagnet(ep.magnet);
      return { kind: "bound", node_id: mappedId, anchor: { x: m.x, y: m.y }, mode: m.mode };
    }
  }
  const pos = ep?.position
    ? { x: ep.position.x - env.originOffset.x, y: ep.position.y - env.originOffset.y }
    : fallbackPos;
  return { kind: "free", pos };
}

/** Build a Canvas `connector` node from a FigJam `CONNECTOR` node and resolved target maps. */
export function buildConnectorNode(
  n: FigJamNode,
  meta: { parent: string | null; zOrder: string },
  env: ConnectorResolveEnv,
): { node: CanvasNodeJson; routing: "straight" | "elbow" } {
  const x = n.x - env.originOffset.x;
  const y = n.y - env.originOffset.y;
  const start = mapConnectorEndpoint(n.connectorStart, { x, y }, env);
  const end = mapConnectorEndpoint(
    n.connectorEnd,
    { x: x + Math.max(20, n.width), y: y + Math.max(20, n.height) },
    env,
  );
  const solid = firstVisibleSolid(n.strokes);
  const routing = n.connectorLineType === "STRAIGHT" ? "straight" : "elbow";
  const trimmedLabel = n.characters?.trim() ?? "";
  const label = trimmedLabel.length > 0 ? trimmedLabel : undefined;

  return {
    routing,
    node: {
      id: env.toCanvasId(n.id),
      parent: meta.parent,
      bounds: { x, y, width: Math.max(4, n.width), height: Math.max(4, n.height) },
      rotation_rad: 0,
      z_order: meta.zOrder,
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
    },
  };
}
