import { asArray, asBoolean, asNumber, asRecord, asString, isNumber, isRecord } from "../e2e-types.ts";
import {
  type CanvasViewportInspection,
  type InspectCard,
  type InspectConnector,
  type InspectMedia,
  type InspectPeer,
  type InspectPoint,
  type InspectRect,
  type InspectRun,
  type InspectSection,
  type InspectSelection,
  type InspectWidget,
} from "./types.ts";

function parsePoint(v: unknown, label: string): InspectPoint {
  const rec = asRecord(v, label);
  return { x: asNumber(rec.x, `${label}.x`), y: asNumber(rec.y, `${label}.y`) };
}

function parseOptRect(v: unknown, label: string): InspectRect | undefined {
  if (v === undefined || v === null) return undefined;
  const rec = asRecord(v, label);
  return {
    left: asNumber(rec.left, `${label}.left`),
    top: asNumber(rec.top, `${label}.top`),
    width: asNumber(rec.width, `${label}.width`),
    height: asNumber(rec.height, `${label}.height`),
  };
}

function parseRun(v: unknown, label: string): InspectRun {
  const rec = asRecord(v, label);
  return {
    left: asNumber(rec.left, `${label}.left`),
    top: asNumber(rec.top, `${label}.top`),
    right: asNumber(rec.right, `${label}.right`),
    bottom: asNumber(rec.bottom, `${label}.bottom`),
    kind: asString(rec.kind, `${label}.kind`),
    text: asString(rec.text, `${label}.text`),
  };
}

function parseCard(v: unknown, label: string): InspectCard {
  const rec = asRecord(v, label);
  return {
    id: asString(rec.id, `${label}.id`),
    left: asNumber(rec.left, `${label}.left`),
    top: asNumber(rec.top, `${label}.top`),
    right: asNumber(rec.right, `${label}.right`),
    bottom: asNumber(rec.bottom, `${label}.bottom`),
    width: asNumber(rec.width, `${label}.width`),
    height: asNumber(rec.height, `${label}.height`),
    rotationRad: asNumber(rec.rotationRad, `${label}.rotationRad`),
    chrome: asString(rec.chrome, `${label}.chrome`),
    font: asString(rec.font, `${label}.font`),
    isEditing: asBoolean(rec.isEditing, `${label}.isEditing`),
    isLocked: asBoolean(rec.isLocked, `${label}.isLocked`),
    runs: asArray(rec.runs, `${label}.runs`).map((r, i) => parseRun(r, `${label}.runs[${i}]`)),
  };
}

function parseSection(v: unknown, label: string): InspectSection {
  const rec = asRecord(v, label);
  return {
    id: asString(rec.id, `${label}.id`),
    left: asNumber(rec.left, `${label}.left`),
    top: asNumber(rec.top, `${label}.top`),
    width: asNumber(rec.width, `${label}.width`),
    height: asNumber(rec.height, `${label}.height`),
    title: asString(rec.title, `${label}.title`),
    pillLeft: asNumber(rec.pillLeft, `${label}.pillLeft`),
    pillTop: asNumber(rec.pillTop, `${label}.pillTop`),
    pillWidth: asNumber(rec.pillWidth, `${label}.pillWidth`),
    pillHeight: asNumber(rec.pillHeight, `${label}.pillHeight`),
    isEditing: asBoolean(rec.isEditing, `${label}.isEditing`),
  };
}

function parseConnector(v: unknown, label: string): InspectConnector {
  const rec = asRecord(v, label);
  return {
    id: asString(rec.id, `${label}.id`),
    startX: asNumber(rec.startX, `${label}.startX`),
    startY: asNumber(rec.startY, `${label}.startY`),
    endX: asNumber(rec.endX, `${label}.endX`),
    endY: asNumber(rec.endY, `${label}.endY`),
    label: asString(rec.label, `${label}.label`),
    ...(isNumber(rec.labelLeft) ? { labelLeft: rec.labelLeft } : {}),
    ...(isNumber(rec.labelTop) ? { labelTop: rec.labelTop } : {}),
    ...(isNumber(rec.labelWidth) ? { labelWidth: rec.labelWidth } : {}),
    ...(isNumber(rec.labelHeight) ? { labelHeight: rec.labelHeight } : {}),
    isEditing: asBoolean(rec.isEditing, `${label}.isEditing`),
  };
}

function parseNamedPoints(arr: unknown, label: string): { kind: string; x: number; y: number }[] {
  return asArray(arr ?? [], label).map((h, i) => {
    const hr = asRecord(h, `${label}[${i}]`);
    return { kind: asString(hr.kind, `${label}.kind`), ...parsePoint(hr, `${label}[${i}]`) };
  });
}

function parseSelection(v: unknown): InspectSelection {
  const rec = asRecord(v, "inspect.selection");
  const rawBox = isRecord(rec.box) ? rec.box : undefined;
  const box = rawBox
    ? {
        left: asNumber(rawBox.left, "selection.box.left"),
        top: asNumber(rawBox.top, "selection.box.top"),
        width: asNumber(rawBox.width, "selection.box.width"),
        height: asNumber(rawBox.height, "selection.box.height"),
        rotationRad: asNumber(rawBox.rotationRad, "selection.box.rotationRad"),
      }
    : undefined;
  const snapGuides = asArray(rec.snapGuides ?? [], "selection.snapGuides").map((g, i) => {
    const gr = asRecord(g, `selection.snapGuides[${i}]`);
    return { axis: asString(gr.axis, "guide.axis"), pos: asNumber(gr.pos, "guide.pos") };
  });
  return {
    box,
    handles: parseNamedPoints(rec.handles, "selection.handles"),
    rotateHandle: rec.rotateHandle != null ? parsePoint(rec.rotateHandle, "selection.rotateHandle") : undefined,
    hoverBox: parseOptRect(rec.hoverBox, "selection.hoverBox"),
    marquee: parseOptRect(rec.marquee, "selection.marquee"),
    lassoPoints: asArray(rec.lassoPoints ?? [], "selection.lassoPoints").map((p, i) =>
      parsePoint(p, `selection.lassoPoints[${i}]`),
    ),
    snapGuides,
    connectorHandles: parseNamedPoints(rec.connectorHandles, "selection.connectorHandles"),
    connectorSnapPoint:
      rec.connectorSnapPoint != null ? parsePoint(rec.connectorSnapPoint, "selection.connectorSnapPoint") : undefined,
  };
}

function parseMediaItem(v: unknown, label: string): InspectMedia {
  const rec = asRecord(v, label);
  return {
    id: asString(rec.id, `${label}.id`),
    left: asNumber(rec.left, `${label}.left`),
    top: asNumber(rec.top, `${label}.top`),
    width: asNumber(rec.width, `${label}.width`),
    height: asNumber(rec.height, `${label}.height`),
    kind: asString(rec.kind, `${label}.kind`),
    sha256: asString(rec.sha256, `${label}.sha256`),
    ...(isNumber(rec.pageIndex) ? { pageIndex: rec.pageIndex } : {}),
    isLocked: asBoolean(rec.isLocked, `${label}.isLocked`),
    status: asString(rec.status, `${label}.status`),
  };
}

function parseWidgetItem(v: unknown, label: string): InspectWidget {
  const rec = asRecord(v, label);
  return {
    id: asString(rec.id, `${label}.id`),
    left: asNumber(rec.left, `${label}.left`),
    top: asNumber(rec.top, `${label}.top`),
    width: asNumber(rec.width, `${label}.width`),
    height: asNumber(rec.height, `${label}.height`),
    active: asBoolean(rec.active, `${label}.active`),
    hasSnapshot: asBoolean(rec.hasSnapshot, `${label}.hasSnapshot`),
    status: asString(rec.status, `${label}.status`),
  };
}

function parsePeerItem(v: unknown, label: string): InspectPeer {
  const rec = asRecord(v, label);
  return {
    peerId: asString(rec.peerId, `${label}.peerId`),
    name: asString(rec.name, `${label}.name`),
    x: asNumber(rec.x, `${label}.x`),
    y: asNumber(rec.y, `${label}.y`),
  };
}

export function parseCanvasViewportInspection(raw: unknown): CanvasViewportInspection {
  const rec = asRecord(raw, "CanvasViewportInspection");
  const vp = asRecord(rec.viewport, "inspect.viewport");
  const cam = asRecord(rec.camera, "inspect.camera");
  return {
    viewport: {
      width: asNumber(vp.width, "viewport.width"),
      height: asNumber(vp.height, "viewport.height"),
      dpr: asNumber(vp.dpr, "viewport.dpr"),
    },
    camera: {
      x: asNumber(cam.x, "camera.x"),
      y: asNumber(cam.y, "camera.y"),
      zoom: asNumber(cam.zoom, "camera.zoom"),
    },
    fontGeneration: asNumber(rec.fontGeneration, "inspect.fontGeneration"),
    cards: asArray(rec.cards, "inspect.cards").map((c, i) => parseCard(c, `cards[${i}]`)),
    sections: asArray(rec.sections, "inspect.sections").map((s, i) => parseSection(s, `sections[${i}]`)),
    connectors: asArray(rec.connectors, "inspect.connectors").map((c, i) => parseConnector(c, `connectors[${i}]`)),
    selection: parseSelection(rec.selection),
    media: asArray(rec.media, "inspect.media").map((m, i) => parseMediaItem(m, `media[${i}]`)),
    widgets: asArray(rec.widgets, "inspect.widgets").map((w, i) => parseWidgetItem(w, `widgets[${i}]`)),
    peers: asArray(rec.peers, "inspect.peers").map((p, i) => parsePeerItem(p, `peers[${i}]`)),
  };
}
